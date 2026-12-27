import { BUNNY_AGENT_NAME } from '@mavis/shared/agent-avatar';

import type { BunnyDb, BunnyTx } from '../../../../infra/db/bunny-store.js';
import type { AppDb } from '../../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { logger as defaultLogger } from '../../../../infra/logging/logger.js';
import { readAssignerBySession, readBunnyAssignedSessionIds } from './assigned-by-bunny.js';
import {
  PROJECTED_EVENT_TYPES,
  REVIEW_REDELIVERED,
  REVIEW_RETRIES_SET,
  TASK_DETAILS_SET,
  assignmentTaskId,
  decodeAssignmentTask,
  encodeAssignmentTask,
  projectTaskFacts,
  sameReviewRetries,
  sameTaskDetails,
  taskDetails,
  type AssignmentTaskRow,
  type ProjectedTaskFacts,
} from './codec.js';
import type {
  AssignedSessionTask,
  AssignmentClosure,
  AssignmentFinishReviewInput,
  AssignmentIdentity,
  AssignmentRecordReportInput,
  AssignmentReviewError,
  AssignmentReviewTask,
  AssignmentReviewRetries,
  AssignmentTaskEventAppend,
  AssignmentTaskEventNote,
  AssignmentTaskEventQuery,
  AssignmentTaskEventRecord,
  AssignmentTaskHistoryWrite,
  AssignmentTaskListOptions,
  AssignmentTaskRepository,
  AssignmentTaskRepositoryOptions,
  SessionAssignment,
} from './contract.js';
import {
  REVIEW_FINISHED,
  TASK_ROUND_ENDED,
  diffTaskEvents,
  type TaskCloseStats,
  type TaskTransitionKind,
} from './events.js';
import type { AssignmentTaskIndex } from './ownership.js';
import { SKIP, assignmentTransitions as T, type AssignmentTransition } from './transitions.js';
import type { AssignmentVerdict } from './verdict.js';

const EVENT_CHUNK = 500;
/** Assigner Session ids per `IN` list, so a wide closure stays under the bound-parameter ceiling. */
const ASSIGNER_CHUNK = 500;
/** How often an index the store never gave may be read again. */
const INDEX_RETRY_INTERVAL_MS = 30_000;

type BunnyDbOrTx = BunnyDb | BunnyTx;

/** What a transition records besides the task itself: its event note and, for `openInSpace`, the space link. */
interface TransitionExtra {
  readonly note?: AssignmentTaskEventNote;
  readonly link?: { readonly spaceId: string };
}

export function createAssignmentTaskRepository(
  options: AssignmentTaskRepositoryOptions,
): AssignmentTaskRepository & AssignmentTaskIndex {
  return new DrizzleAssignmentTaskRepository(options);
}

class DrizzleAssignmentTaskRepository implements AssignmentTaskRepository, AssignmentTaskIndex {
  private readonly nowMs: () => number;
  private readonly logger: NonNullable<AssignmentTaskRepositoryOptions['logger']>;
  /** Assigner Agent by task Session; every write below keeps it (see {@link AssignmentTaskIndex}). */
  private assigners = new Map<string, string>();
  /** Whether the index has been read from the store at least once. */
  private loaded = false;
  /** When the store was last read for the index. */
  private loadAttemptAtMs = 0;

  constructor(private readonly options: AssignmentTaskRepositoryOptions) {
    this.nowMs = options.nowMs ?? Date.now;
    this.logger = options.logger ?? defaultLogger;
    this.reloadAssigners();
  }

  assignerOf(sessionId: string): string | undefined {
    return this.assigners.get(sessionId);
  }

  storedAssignerOf(sessionId: string): string | undefined {
    const known = this.assigners.get(sessionId);
    if (known !== undefined || this.storeEmpty()) return known;
    try {
      const stored = readAssignerBySession(this.options.db, [sessionId]).get(sessionId);
      if (stored !== undefined) this.assigners.set(sessionId, stored);
      return stored;
    } catch (error) {
      this.logger.warn(
        { sessionId, error: error instanceof Error ? error.message : String(error) },
        'Assignment task could not be read from the store; the Session reads as having no task',
      );
      return undefined;
    }
  }

  /**
   * A read that fails keeps the index it had: after a failed reload the
   * Sessions known to have a task keep it. Only a store never read leaves the
   * index empty, and every Session then reads as having no task.
   */
  reloadAssigners(): void {
    this.loadAttemptAtMs = this.nowMs();
    if (this.storeEmpty()) {
      this.assigners = new Map();
      this.loaded = true;
      return;
    }
    try {
      this.assigners = new Map(readAssignerBySession(this.options.db));
      this.loaded = true;
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        this.loaded
          ? 'Assignment task index could not be reloaded; the last loaded index is kept'
          : 'Assignment task index could not be loaded; Sessions read as having no task',
      );
    }
  }

  available(): boolean {
    return this.loaded;
  }

  retryLoad(): boolean {
    if (!this.loaded && this.nowMs() - this.loadAttemptAtMs >= INDEX_RETRY_INTERVAL_MS)
      this.reloadAssigners();
    return this.loaded;
  }

  hasAssignmentMessage(sessionId: string): boolean {
    return this.options.sessions
      .all<{ context: string | null }>(
        sql`
          SELECT source_context_json AS context
          FROM local_runtime_message_rows
          WHERE session_id = ${sessionId}
            AND role = 'user'
            AND source_context_json LIKE '%"assignment"%'
        `,
      )
      .some(({ context }) => hasAssignmentOrigin(context));
  }

  async get(sessionId: string): Promise<SessionAssignment | undefined> {
    if (this.storeEmpty()) return undefined;
    return readOne(this.options.db, sessionId);
  }

  async getMany(sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionAssignment>> {
    if (this.storeEmpty()) return new Map();
    const rows: AssignmentTaskRow[] = chunks([...new Set(sessionIds)]).flatMap((chunk) =>
      selectTasksBySessionIds(this.options.db, chunk),
    );
    return new Map(
      decodeRows(this.options.db, rows).map((task) => [task.sessionId, task.assignment]),
    );
  }

  /**
   * Tasks joined with their Sessions in application code: the tasks come from
   * the Bunny store, then their Sessions from the shared database. A task whose
   * Session is gone (or not a v3 Session) is dropped here.
   */
  async list(options: AssignmentTaskListOptions = {}): Promise<AssignedSessionTask[]> {
    if (this.storeEmpty()) return [];
    const predicates = listPredicates(options);
    const where = predicates.length ? sql`WHERE ${sql.and(predicates)}` : sql.literal('');
    const rows = this.options.db
      .all<RawAssignmentTaskRow>(
        sql`SELECT ${TASK_COLUMNS} FROM local_runtime_assignment_tasks ${where}`,
      )
      .map(mapTaskRow);
    const order = this.sessionOrder(
      rows.map((row) => row.sessionId),
      options.archived,
    );
    const kept = rows
      .filter((row) => order.has(row.sessionId))
      // The order Session listing uses, so recovery and report batches keep their sequence.
      .sort((a, b) => compareSessions(order.get(a.sessionId)!, order.get(b.sessionId)!));
    return decodeRows(this.options.db, kept);
  }

  async open(
    sessionId: string,
    assignment: SessionAssignment,
    note?: AssignmentTaskEventNote,
  ): Promise<SessionAssignment> {
    const opened = this.transition(sessionId, 'open', T.open(sessionId, assignment), { note });
    if (!opened) throw new Error(`Assignment target was deleted: ${sessionId}`);
    return opened;
  }

  async openInSpace(
    sessionId: string,
    assignment: SessionAssignment,
    spaceId: string,
    note?: AssignmentTaskEventNote,
  ): Promise<SessionAssignment> {
    const opened = this.transition(sessionId, 'open', T.open(sessionId, assignment), {
      note,
      link: { spaceId },
    });
    if (!opened) throw new Error(`Assignment target was deleted: ${sessionId}`);
    return opened;
  }

  async reassign(
    sessionId: string,
    assignment: SessionAssignment,
    note?: AssignmentTaskEventNote,
  ): Promise<SessionAssignment | undefined> {
    return this.transition(sessionId, 'reassign', T.reassign(assignment), { note });
  }

  async restore(
    sessionId: string,
    applied: AssignmentIdentity,
    previous: SessionAssignment | undefined,
  ): Promise<boolean> {
    return this.applied(sessionId, 'restore', T.restore(applied, previous));
  }

  async close(
    sessionId: string,
    completion: AssignmentClosure,
  ): Promise<SessionAssignment | undefined> {
    return this.transition(sessionId, 'close', T.close(completion));
  }

  async reopen(sessionId: string, startedAt: number, turnId?: string): Promise<boolean> {
    return this.applied(sessionId, 'reopen', T.reopen(startedAt), turnId ? { turnId } : {});
  }

  async clearPendingStart(
    sessionId: string,
    note?: AssignmentTaskEventNote,
  ): Promise<SessionAssignment | undefined> {
    return this.transition(sessionId, 'clearPendingStart', T.clearPendingStart(), { note });
  }

  async recordReport(
    sessionId: string,
    expected: AssignmentIdentity,
    input: AssignmentRecordReportInput,
  ): Promise<boolean> {
    const { round, ...report } = input;
    return this.applied(
      sessionId,
      'recordReport',
      T.recordReport(expected, report),
      round ? { round } : {},
    );
  }

  async resumeReview(sessionId: string, turnId: string): Promise<boolean> {
    return this.applied(sessionId, 'resumeReview', T.resumeReview(turnId));
  }

  async startVerdictReview(sessionId: string, reviewTask: AssignmentReviewTask): Promise<boolean> {
    return this.applied(sessionId, 'startVerdictReview', T.startVerdictReview(reviewTask));
  }

  async recordVerdict(sessionId: string, verdict: AssignmentVerdict): Promise<boolean> {
    return this.applied(sessionId, 'recordVerdict', T.recordVerdict(verdict));
  }

  async claimVerdict(
    sessionId: string,
    claim: { readonly by: string; readonly at: number },
  ): Promise<boolean> {
    return this.applied(sessionId, 'claimVerdict', T.claimVerdict(claim));
  }

  async abandonVerdictReview(sessionId: string, input: AssignmentReviewError): Promise<boolean> {
    return this.applied(sessionId, 'abandonVerdictReview', T.abandonVerdictReview(input));
  }

  async finishReview(
    sessionId: string,
    input: AssignmentFinishReviewInput,
  ): Promise<SessionAssignment | undefined> {
    const { result, ...review } = input;
    return this.transition(sessionId, 'finishReview', T.finishReview(review), {
      note: result ? { reviewResult: result } : {},
    });
  }

  async appendEvent(sessionId: string, event: AssignmentTaskEventAppend): Promise<boolean> {
    if (this.storeEmpty()) return false;
    const row = selectTask(this.options.db, sessionId);
    if (!row) return false;
    const append = (db: BunnyDbOrTx) => {
      const createdAtMs = this.nowMs();
      const inserted = db.get<{ seq: number }>(sql`
        INSERT INTO local_runtime_assignment_task_events
          (task_id, type, payload_json, dedupe_key, created_at_ms)
        VALUES (
          ${row.taskId}, ${event.type}, ${JSON.stringify(event.payload)},
          ${event.dedupeKey}, ${createdAtMs}
        )
        ON CONFLICT DO NOTHING
        RETURNING seq AS seq
      `);
      if (!inserted) return false;
      const { taskId, sessionId: task, assignerSessionId, assignerAgentName } = row;
      return [
        {
          seq: inserted.seq,
          taskId,
          sessionId: task,
          assignerSessionId,
          assignerAgentName,
          type: event.type,
          payload: event.payload,
          createdAtMs,
        },
      ];
    };
    if (!this.options.historyWritten) return append(this.options.db) !== false;
    return this.options.db.transaction(
      (tx) => {
        const written = append(tx);
        if (written) this.historyWritten(tx, written);
        return written !== false;
      },
      { behavior: 'immediate' },
    );
  }

  /** The history observer, inside the writing transaction; it never fails the write. */
  private historyWritten(tx: BunnyTx, events: readonly AssignmentTaskHistoryWrite[]): void {
    if (!events.length || !this.options.historyWritten) return;
    try {
      this.options.historyWritten(tx, events);
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'Assignment task history observer failed; the transition is kept',
      );
    }
  }

  async listEvents(query: AssignmentTaskEventQuery): Promise<AssignmentTaskEventRecord[]> {
    if (this.storeEmpty()) return [];
    const conditions: SqlFragment[] = [];
    if (query.sessionId !== undefined) conditions.push(sql`t.session_id = ${query.sessionId}`);
    if (query.types) conditions.push(sql.in('e.type', [...query.types]));
    if (query.afterSeq !== undefined) conditions.push(sql`e.seq > ${query.afterSeq}`);
    const where = conditions.length ? sql`WHERE ${sql.and(conditions)}` : sql.literal('');
    const limit = query.limit === undefined ? sql.literal('') : sql`LIMIT ${query.limit}`;
    return this.options.db
      .all<{ seq: number; sessionId: string; type: string; payload: string; createdAtMs: number }>(
        sql`
          SELECT e.seq AS seq, t.session_id AS sessionId, e.type AS type,
                 e.payload_json AS payload, e.created_at_ms AS createdAtMs
          FROM local_runtime_assignment_task_events AS e
          INNER JOIN local_runtime_assignment_tasks AS t ON t.task_id = e.task_id
          ${where}
          ORDER BY e.seq ASC
          ${limit}
        `,
      )
      .map((row) => ({
        seq: row.seq,
        sessionId: row.sessionId,
        type: row.type,
        payload: JSON.parse(row.payload) as Record<string, unknown>,
        createdAtMs: row.createdAtMs,
      }));
  }

  /**
   * @see AssignmentTaskRepository.reviewedTaskIds
   *
   * The review Turn is matched and the Sessions de-duplicated in SQL, against the partial
   * expression index `idx_assignment_task_events_review_turn`. Only the ids come back: no
   * payload is decoded and no row of another Turn is materialised.
   */
  async reviewedTaskIds(reviewTurnId: string): Promise<readonly string[]> {
    if (this.storeEmpty()) return [];
    return this.options.db
      .all<{ sessionId: string }>(sql`
        SELECT t.session_id AS sessionId
        FROM local_runtime_assignment_task_events AS e
        INNER JOIN local_runtime_assignment_tasks AS t ON e.task_id = t.task_id
        WHERE e.type = ${REVIEW_FINISHED}
          AND json_extract(e.payload_json, '$.reviewTurnId') = ${reviewTurnId}
        GROUP BY t.session_id
      `)
      .map((row) => row.sessionId);
  }

  bunnyCreatedSessionIds(): string[] {
    if (this.storeEmpty()) return [];
    // A follow-up rewrites the assignment's via to 'send'. Its opening event retains the creator.
    return this.options.db
      .all<{ id: string }>(sql`
        SELECT t.session_id AS id
        FROM local_runtime_assignment_tasks AS t
        INNER JOIN local_runtime_assignment_task_events AS e ON e.task_id = t.task_id
        WHERE e.type = 'task.opened'
          AND json_extract(e.payload_json, '$.via') = 'create'
          AND json_extract(e.payload_json, '$.assigner') = ${BUNNY_AGENT_NAME}
      `)
      .map((row) => row.id);
  }

  async bunnyAssignedSessionIds(): Promise<string[]> {
    if (this.storeEmpty()) return [];
    return readBunnyAssignedSessionIds(this.options.db);
  }

  async assignerBySession(sessionIds?: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (this.storeEmpty()) return new Map();
    return readAssignerBySession(this.options.db, sessionIds);
  }

  async deleteForSession(sessionId: string): Promise<number> {
    if (this.storeEmpty()) return 0;
    const deleted = this.options.db.run(
      sql`DELETE FROM local_runtime_assignment_tasks WHERE session_id = ${sessionId}`,
    ).changes;
    this.assigners.delete(sessionId);
    return deleted;
  }

  async listSessionIds(): Promise<string[]> {
    if (this.storeEmpty()) return [];
    return this.options.db
      .all<{ sessionId: string }>(
        sql`SELECT session_id AS sessionId FROM local_runtime_assignment_tasks`,
      )
      .map((row) => row.sessionId);
  }

  async deleteForSessions(sessionIds: readonly string[]): Promise<number> {
    if (this.storeEmpty()) return 0;
    let deleted = 0;
    for (const chunk of chunks([...new Set(sessionIds)])) {
      deleted += this.options.db.run(
        sql`DELETE FROM local_runtime_assignment_tasks WHERE ${sql.in('session_id', chunk)}`,
      ).changes;
      for (const sessionId of chunk) this.assigners.delete(sessionId);
    }
    return deleted;
  }

  /** The store holds nothing yet, so it has no task row to read or delete. */
  private storeEmpty(): boolean {
    return this.options.storeHasData?.() === false;
  }

  /** Whether the transition ran (it may have removed the task). */
  private applied(
    sessionId: string,
    kind: TaskTransitionKind,
    apply: AssignmentTransition,
    note?: AssignmentTaskEventNote,
  ): boolean {
    return this.run(sessionId, kind, apply, { note }).ran;
  }

  /**
   * Runs one named transition. Returns the new projection, or undefined when
   * the Session is gone, the task was removed, or the transition skipped.
   */
  private transition(
    sessionId: string,
    kind: TaskTransitionKind,
    apply: AssignmentTransition,
    extra?: TransitionExtra,
  ): SessionAssignment | undefined {
    return this.run(sessionId, kind, apply, extra).next;
  }

  /**
   * The three steps of a transition. Neither database's transaction is opened
   * inside the other's: ① the Session must exist in the shared database; ② the
   * task (and, for `openInSpace`, its space link) is written in one immediate
   * Bunny store transaction; ③ the Session's `updatedAtMs` is refreshed. When
   * ③ finds no Session it was deleted after ①, so the task just written is
   * removed again. A failing ③ only warns: the task is the fact this call
   * records, and `updatedAtMs` only orders listings.
   */
  private run(
    sessionId: string,
    kind: TaskTransitionKind,
    apply: AssignmentTransition,
    { note = {}, link }: TransitionExtra = {},
  ): { ran: boolean; next: SessionAssignment | undefined } {
    const skipped = { ran: false, next: undefined };
    if (kind !== 'open' && kind !== 'restore' && this.storeEmpty()) return skipped;
    if (!this.sessionExists(sessionId)) return skipped;
    const nowMs = this.nowMs();
    const written = this.options.db.transaction(
      (tx) => {
        const row = selectTask(tx, sessionId);
        const current = row ? decodeAssignmentTask(row, readFacts(tx, row.taskId)) : undefined;
        const next = apply(current);
        if (next === SKIP) return undefined;
        if (next) {
          const history = writeTask(tx, {
            sessionId,
            row,
            current,
            next,
            nowMs,
            kind,
            note,
            userMessages: (openedAtMs) =>
              userMessageCount(this.options.sessions, { sessionId, openedAtMs }),
            totalTokens: (openedAtMs) =>
              taskTokenTotal(this.options.sessions, { sessionId, openedAtMs }),
          });
          if (link) linkSpace(tx, sessionId, link.spaceId, nowMs);
          this.historyWritten(tx, history);
        } else if (row)
          tx.run(
            sql`DELETE FROM local_runtime_assignment_tasks WHERE task_id = ${row.taskId}`,
          );
        else return undefined;
        return { next };
      },
      { behavior: 'immediate' },
    );
    if (!written) return skipped;
    if (written.next) this.assigners.set(sessionId, written.next.assignerAgentName);
    else this.assigners.delete(sessionId);
    if (this.touchSession(sessionId, nowMs) === 0) {
      if (written.next) this.compensate(sessionId, link !== undefined);
      return skipped;
    }
    return { ran: true, next: written.next };
  }

  private sessionExists(sessionId: string): boolean {
    return Boolean(
      this.options.sessions.get<{ sessionId: string }>(sql`
        SELECT session_id AS sessionId FROM local_runtime_sessions
        WHERE session_id = ${sessionId} AND columnar_version = 3
        LIMIT 1
      `),
    );
  }

  /** Rows refreshed; undefined when the refresh failed and the result is unknown. */
  private touchSession(sessionId: string, nowMs: number): number | undefined {
    try {
      return this.options.sessions.run(sql`
        UPDATE local_runtime_sessions SET updated_at_ms = ${nowMs}
        WHERE session_id = ${sessionId} AND columnar_version = 3
      `).changes;
    } catch (error) {
      this.logger.warn(
        { sessionId, error: error instanceof Error ? error.message : String(error) },
        'Assignment task written but the Session updatedAtMs refresh failed',
      );
      return undefined;
    }
  }

  /** The Session was deleted mid-transition: drop the orphan task (idempotent). */
  private compensate(sessionId: string, linked: boolean): void {
    this.options.db.transaction(
      (tx) => {
        tx.run(
          sql`DELETE FROM local_runtime_assignment_tasks WHERE session_id = ${sessionId}`,
        );
        if (linked)
          tx.run(
            sql`DELETE FROM local_runtime_task_space_sessions WHERE session_id = ${sessionId}`,
          );
      },
      { behavior: 'immediate' },
    );
    this.assigners.delete(sessionId);
  }

  /** Shared-database order facts of the Sessions that still exist, by id. */
  private sessionOrder(
    sessionIds: readonly string[],
    archived: boolean | undefined,
  ): Map<string, SessionOrder> {
    const order = new Map<string, SessionOrder>();
    for (const chunk of chunks([...new Set(sessionIds)])) {
      const archivedCondition =
        archived === undefined ? sql.literal('') : sql`AND archived = ${archived ? 1 : 0}`;
      const rows = this.options.sessions.all<SessionOrder>(sql`
        SELECT session_id AS sessionId, updated_at_ms AS updatedAtMs,
               created_at_ms AS createdAtMs
        FROM local_runtime_sessions
        WHERE ${sql.in('session_id', chunk)} AND columnar_version = 3 ${archivedCondition}
      `);
      for (const row of rows) order.set(row.sessionId, row);
    }
    return order;
  }
}

interface SessionOrder {
  readonly sessionId: string;
  readonly updatedAtMs: number;
  readonly createdAtMs: number | null;
}

/** `updated_at_ms DESC, created_at_ms DESC, session_id ASC`, with SQLite's NULL-last DESC. */
function compareSessions(a: SessionOrder, b: SessionOrder): number {
  return (
    b.updatedAtMs - a.updatedAtMs ||
    (b.createdAtMs ?? -Infinity) - (a.createdAtMs ?? -Infinity) ||
    compareIds(a.sessionId, b.sessionId)
  );
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function chunks<T>(values: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += EVENT_CHUNK)
    result.push(values.slice(index, index + EVENT_CHUNK));
  return result;
}

function linkSpace(tx: BunnyTx, sessionId: string, spaceId: string, nowMs: number): void {
  tx.run(sql`
    INSERT INTO local_runtime_task_space_sessions (session_id, space_id, created_at_ms)
    VALUES (${sessionId}, ${spaceId}, ${nowMs})
    ON CONFLICT (session_id) DO UPDATE SET space_id = excluded.space_id
  `);
}

interface TaskWrite {
  readonly sessionId: string;
  /** The stored row before this transition, if any. */
  readonly row: AssignmentTaskRow | undefined;
  readonly current: SessionAssignment | undefined;
  readonly next: SessionAssignment;
  readonly nowMs: number;
  readonly kind: TaskTransitionKind;
  readonly note: AssignmentTaskEventNote;
  /**
   * Counts the person's messages since `openedAtMs`. Messages live in the shared
   * database, so this is one read-only query there, made only when the task closes;
   * it opens no shared-database transaction inside the Bunny store's.
   */
  readonly userMessages: (openedAtMs: number) => number;
  /** The task session's input + output tokens since it opened, from the shared database. */
  readonly totalTokens: (openedAtMs: number) => number;
}

/** Writes the task row and its history; returns the history events it wrote. */
function writeTask(db: BunnyDbOrTx, write: TaskWrite): AssignmentTaskHistoryWrite[] {
  const { sessionId, row, current, next, nowMs } = write;
  const columns = encodeAssignmentTask(next);
  const taskId = row?.taskId ?? assignmentTaskId(sessionId);
  const assignerWasRoot =
    columns.assignerWasRoot == null ? null : columns.assignerWasRoot ? 1 : 0;
  const reportBack = columns.reportBack ? 1 : 0;
  const doneWhen = columns.doneWhen == null ? null : JSON.stringify(columns.doneWhen);
  const originChannel =
    columns.originChannel == null ? null : JSON.stringify(columns.originChannel);
  const pendingStartAttachments =
    columns.pendingStartAttachments == null
      ? null
      : JSON.stringify(columns.pendingStartAttachments);
  if (row)
    db.run(sql`
      UPDATE local_runtime_assignment_tasks SET
        assigner_session_id = ${columns.assignerSessionId},
        assigner_agent_name = ${columns.assignerAgentName},
        assigner_was_root = ${assignerWasRoot},
        via = ${columns.via},
        depth = ${columns.depth},
        report_back = ${reportBack},
        assigned_at_ms = ${columns.assignedAtMs},
        goal = ${columns.goal},
        done_when_json = ${doneWhen},
        user_words = ${columns.userWords},
        origin_channel_json = ${originChannel},
        request_id = ${columns.requestId},
        request_assigner_session_id = ${columns.requestAssignerSessionId},
        last_reported_key = ${columns.lastReportedKey},
        pending_start_content = ${columns.pendingStartContent},
        pending_start_queued_at_ms = ${columns.pendingStartQueuedAtMs},
        pending_start_attachments_json = ${pendingStartAttachments},
        completion_state = ${columns.completionState},
        completion_by = ${columns.completionBy},
        completion_at_ms = ${columns.completionAtMs},
        completion_summary = ${columns.completionSummary},
        review_session_id = ${columns.reviewSessionId},
        review_turn_id = ${columns.reviewTurnId},
        review_report_key = ${columns.reviewReportKey},
        review_summary = ${columns.reviewSummary},
        revision = ${row.revision + 1},
        updated_at_ms = ${Math.max(nowMs, row.createdAtMs)}
      WHERE task_id = ${taskId}
    `);
  else
    db.run(sql`
      INSERT INTO local_runtime_assignment_tasks (
        task_id, session_id, assigner_session_id, assigner_agent_name, assigner_was_root,
        via, depth, report_back, assigned_at_ms, goal, done_when_json, user_words,
        origin_channel_json, request_id, request_assigner_session_id, last_reported_key,
        pending_start_content, pending_start_queued_at_ms, pending_start_attachments_json,
        completion_state, completion_by, completion_at_ms, completion_summary,
        review_session_id, review_turn_id, review_report_key, review_summary,
        revision, created_at_ms, updated_at_ms
      ) VALUES (
        ${taskId}, ${sessionId}, ${columns.assignerSessionId}, ${columns.assignerAgentName},
        ${assignerWasRoot}, ${columns.via}, ${columns.depth}, ${reportBack},
        ${columns.assignedAtMs}, ${columns.goal}, ${doneWhen}, ${columns.userWords},
        ${originChannel}, ${columns.requestId}, ${columns.requestAssignerSessionId},
        ${columns.lastReportedKey}, ${columns.pendingStartContent},
        ${columns.pendingStartQueuedAtMs}, ${pendingStartAttachments},
        ${columns.completionState}, ${columns.completionBy}, ${columns.completionAtMs},
        ${columns.completionSummary}, ${columns.reviewSessionId}, ${columns.reviewTurnId},
        ${columns.reviewReportKey}, ${columns.reviewSummary},
        0, ${nowMs}, ${nowMs}
      )
    `);
  const written: AssignmentTaskHistoryWrite[] = [];
  const insert = (event: { readonly type: string; readonly payload: Record<string, unknown> }) => {
    const { seq } = db.get<{ seq: number }>(sql`
      INSERT INTO local_runtime_assignment_task_events
        (task_id, type, payload_json, dedupe_key, created_at_ms)
      VALUES (
        ${taskId}, ${event.type}, ${JSON.stringify(event.payload)}, NULL, ${nowMs}
      )
      RETURNING seq AS seq
    `)!;
    written.push({
      seq,
      taskId,
      sessionId,
      type: event.type,
      payload: event.payload,
      createdAtMs: nowMs,
      assignerSessionId: next.assignerSessionId,
      assignerAgentName: next.assignerAgentName,
    });
  };
  if (!sameReviewRetries(current?.reviewRetries, next.reviewRetries))
    insert(retryEvent(next.reviewRetries));
  const details = taskDetails(next);
  if (!sameTaskDetails(taskDetails(current), details))
    insert({ type: TASK_DETAILS_SET, payload: { details } });
  const events = diffTaskEvents({
    kind: write.kind,
    current,
    next,
    note: write.note,
    nowMs,
    closeStats: () => {
      const openedAtMs = row?.createdAtMs ?? nowMs;
      return closeStats(db, {
        taskId,
        openedAtMs,
        userMessages: write.userMessages(openedAtMs),
        totalTokens: write.totalTokens(openedAtMs),
      });
    },
  });
  for (const event of events) insert(event);
  return written;
}

/**
 * Rounds and user rounds are counted from the task's own round history in the
 * Bunny store; the user message count comes from the shared database.
 */
function closeStats(
  db: BunnyDbOrTx,
  task: {
    readonly taskId: string;
    readonly openedAtMs: number;
    readonly userMessages: number;
    readonly totalTokens: number;
  },
): TaskCloseStats {
  const { taskId, openedAtMs, userMessages, totalTokens } = task;
  const rounds = db
    .all<{ payload: string }>(
      sql`SELECT payload_json AS payload FROM local_runtime_assignment_task_events
        WHERE task_id = ${taskId} AND type = ${TASK_ROUND_ENDED}`,
    )
    .map((row) => ({ payload: JSON.parse(row.payload) as Record<string, unknown> }));
  return {
    rounds: rounds.length,
    userTurns: rounds.filter(({ payload }) => payload.initiator === 'user').length,
    userMessages,
    openedAtMs,
    totalTokens,
  };
}

/**
 * Input + output tokens recorded for the task session since it opened, every round and
 * whoever started it; one indexed aggregate read, made only when the task closes.
 */
function taskTokenTotal(
  db: AppDb,
  task: { readonly sessionId: string; readonly openedAtMs: number },
): number {
  const row = db.get<{ total: number }>(sql`
    SELECT coalesce(sum(input_tokens + output_tokens), 0) AS total
    FROM local_runtime_token_usage
    WHERE session_id = ${task.sessionId} AND ts >= ${task.openedAtMs}
  `);
  return Number(row?.total ?? 0);
}

/**
 * Messages the person typed into the task session since it opened, including
 * ones merged into a running turn. Messages carrying an assignment origin
 * (the assigner's create/send) and permission replies are not the person's.
 */
function userMessageCount(
  db: AppDb,
  task: { readonly sessionId: string; readonly openedAtMs: number },
): number {
  return db
    .all<{ context: string | null }>(sql`
      SELECT source_context_json AS context
      FROM local_runtime_message_rows
      WHERE session_id = ${task.sessionId}
        AND role = 'user'
        AND created_at_ms >= ${task.openedAtMs}
        AND (${sql.in('source', [...USER_TYPED_SOURCES])} OR source LIKE 'channel:%')
        AND instr(data_json, '<permission-response>') = 0
    `)
    .filter(({ context }) => !hasAssignmentOrigin(context)).length;
}

/** Sources of input typed by the person; agent, cron and system sources are not. */
const USER_TYPED_SOURCES = new Set([
  'api',
  'conversation-mutation',
  'miniapp',
  'code_review',
  'channel',
]);

function hasAssignmentOrigin(contextJson: string | null): boolean {
  if (!contextJson) return false;
  try {
    const context = JSON.parse(contextJson) as { origin?: { assignment?: unknown } } | null;
    return Boolean(context?.origin?.assignment);
  } catch {
    return false;
  }
}

function retryEvent(retries: AssignmentReviewRetries | undefined): {
  type: string;
  payload: Record<string, unknown>;
} {
  return retries
    ? {
        type: REVIEW_REDELIVERED,
        payload: { reportKey: retries.reportKey, attempt: retries.count },
      }
    : { type: REVIEW_RETRIES_SET, payload: { reviewRetries: null } };
}

function readOne(db: BunnyDbOrTx, sessionId: string): SessionAssignment | undefined {
  const row = selectTask(db, sessionId);
  return row ? decodeAssignmentTask(row, readFacts(db, row.taskId)) : undefined;
}

const TASK_COLUMNS = sql`
  task_id AS taskId, session_id AS sessionId, assigner_session_id AS assignerSessionId,
  assigner_agent_name AS assignerAgentName, assigner_was_root AS assignerWasRoot,
  via, depth, report_back AS reportBack, assigned_at_ms AS assignedAtMs, goal,
  done_when_json AS doneWhen, user_words AS userWords, origin_channel_json AS originChannel,
  request_id AS requestId, request_assigner_session_id AS requestAssignerSessionId,
  pending_start_content AS pendingStartContent, pending_start_queued_at_ms AS pendingStartQueuedAtMs,
  pending_start_attachments_json AS pendingStartAttachments, completion_state AS completionState,
  completion_by AS completionBy, completion_at_ms AS completionAtMs, completion_summary AS completionSummary,
  review_session_id AS reviewSessionId, review_turn_id AS reviewTurnId,
  review_report_key AS reviewReportKey, review_summary AS reviewSummary,
  last_reported_key AS lastReportedKey, revision, created_at_ms AS createdAtMs, updated_at_ms AS updatedAtMs
`;

interface RawAssignmentTaskRow {
  readonly taskId: string;
  readonly sessionId: string;
  readonly assignerSessionId: string;
  readonly assignerAgentName: string;
  readonly assignerWasRoot: number | null;
  readonly via: string;
  readonly depth: number;
  readonly reportBack: number;
  readonly assignedAtMs: number;
  readonly goal: string | null;
  readonly doneWhen: string | null;
  readonly userWords: string | null;
  readonly originChannel: string | null;
  readonly requestId: string | null;
  readonly requestAssignerSessionId: string | null;
  readonly pendingStartContent: string | null;
  readonly pendingStartQueuedAtMs: number | null;
  readonly pendingStartAttachments: string | null;
  readonly completionState: string | null;
  readonly completionBy: string | null;
  readonly completionAtMs: number | null;
  readonly completionSummary: string | null;
  readonly reviewSessionId: string | null;
  readonly reviewTurnId: string | null;
  readonly reviewReportKey: string | null;
  readonly reviewSummary: string | null;
  readonly lastReportedKey: string | null;
  readonly revision: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

function mapTaskRow(row: RawAssignmentTaskRow): AssignmentTaskRow {
  const {
    assignerWasRoot,
    reportBack,
    doneWhen,
    originChannel,
    pendingStartAttachments,
    ...rest
  } = row;
  return {
    ...rest,
    assignerWasRoot: assignerWasRoot === null ? null : Number(assignerWasRoot) === 1,
    reportBack: Number(reportBack) === 1,
    doneWhen: parseJson<string[]>(doneWhen),
    originChannel: parseJson<AssignmentTaskRow['originChannel']>(originChannel),
    pendingStartAttachments: parseJson<string[]>(pendingStartAttachments),
  };
}

function parseJson<T>(value: string | null): T | null {
  return value === null ? null : (JSON.parse(value) as T);
}

function selectTask(db: BunnyDbOrTx, sessionId: string): AssignmentTaskRow | undefined {
  const row = db.get<RawAssignmentTaskRow>(
    sql`SELECT ${TASK_COLUMNS} FROM local_runtime_assignment_tasks
      WHERE session_id = ${sessionId} LIMIT 1`,
  );
  return row ? mapTaskRow(row) : undefined;
}

function selectTasksBySessionIds(
  db: BunnyDbOrTx,
  sessionIds: readonly string[],
): AssignmentTaskRow[] {
  return db
    .all<RawAssignmentTaskRow>(
      sql`SELECT ${TASK_COLUMNS} FROM local_runtime_assignment_tasks
        WHERE ${sql.in('session_id', sessionIds)}`,
    )
    .map(mapTaskRow);
}

function readFacts(db: BunnyDbOrTx, taskId: string): ProjectedTaskFacts {
  return projectTaskFacts(projectedEvents(db, [taskId]));
}

function projectedEvents(db: BunnyDbOrTx, taskIds: readonly string[]) {
  const events: {
    taskId: string;
    type: string;
    payload: Record<string, unknown>;
    seq: number;
  }[] = [];
  for (let index = 0; index < taskIds.length; index += EVENT_CHUNK) {
    const chunk = taskIds.slice(index, index + EVENT_CHUNK);
    const rows = db.all<{ taskId: string; type: string; payload: string; seq: number }>(sql`
      SELECT task_id AS taskId, type, payload_json AS payload, seq
      FROM local_runtime_assignment_task_events
      WHERE ${sql.in('task_id', chunk)} AND ${sql.in('type', [...PROJECTED_EVENT_TYPES])}
      ORDER BY seq ASC
    `);
    for (const row of rows)
      events.push({
        taskId: row.taskId,
        type: row.type,
        payload: JSON.parse(row.payload) as Record<string, unknown>,
        seq: row.seq,
      });
  }
  return events;
}

function decodeRows(db: BunnyDbOrTx, rows: readonly AssignmentTaskRow[]): AssignedSessionTask[] {
  if (!rows.length) return [];
  const byTask = new Map<string, { type: string; payload: Record<string, unknown> }[]>();
  for (const event of projectedEvents(
    db,
    rows.map((row) => row.taskId),
  )) {
    const list = byTask.get(event.taskId) ?? [];
    list.push(event);
    byTask.set(event.taskId, list);
  }
  return rows.map((row) => ({
    sessionId: row.sessionId,
    assignment: decodeAssignmentTask(row, projectTaskFacts(byTask.get(row.taskId) ?? [])),
  }));
}

/** Task-side filters, applied in the Bunny store. */
function listPredicates(options: AssignmentTaskListOptions): SqlFragment[] {
  // `archived` is a Session fact, filtered in `sessionOrder`.
  const predicates: SqlFragment[] = [];
  if (options.assignerAgentName !== undefined)
    predicates.push(sql`assigner_agent_name = ${options.assignerAgentName}`);
  if (options.assignerSessionId !== undefined)
    predicates.push(assignerSessionPredicate(options.assignerSessionId));
  if (options.reviewSessionId !== undefined)
    predicates.push(sql`review_session_id = ${options.reviewSessionId}`);
  if (options.pendingStart) predicates.push(sql`pending_start_queued_at_ms IS NOT NULL`);
  if (options.request)
    predicates.push(
      sql`(request_assigner_session_id = ${options.request.assignerSessionId} AND request_id = ${options.request.requestId})`,
    );
  return predicates;
}

/**
 * The assigner Session filter, chunked the way every other id-set read here is:
 * one `IN` list per {@link ASSIGNER_CHUNK} ids keeps the statement under the
 * SQLite bound-parameter ceiling however wide a coordinator's closure grew.
 * No id at all matches nothing, never everything.
 */
function assignerSessionPredicate(value: string | readonly string[]): SqlFragment {
  const ids = typeof value === 'string' ? [value] : [...new Set(value)];
  if (ids.length === 0) return sql`0`;
  const parts: SqlFragment[] = [];
  for (let index = 0; index < ids.length; index += ASSIGNER_CHUNK)
    parts.push(sql.in('assigner_session_id', ids.slice(index, index + ASSIGNER_CHUNK)));
  const [first, ...rest] = parts;
  if (!first) return sql`0`;
  return rest.length === 0 ? first : sql.or([first, ...rest]);
}
