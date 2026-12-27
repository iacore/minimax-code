import { listInternalDefaultRootIds } from '../../shared/internal-default-roots.js';

import type { AppDb } from '../../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import {
  assertSessionModelSnapshot,
  normalizeSessionModelUpdate,
  syncSessionAgentDefinitionModel,
} from './drizzle/model-update.js';
import { isSameSessionAgentName } from '../agent-name.js';
import {
  agentStateRow,
  agentTurnTerminal,
  assertAgentStateMutation,
  decideAgentState,
  type AgentStateRow,
} from './agent-state.js';
import {
  decodeSessionRow,
  encodeSessionRow,
  withoutRootAppMode,
  type SessionStorageRow,
} from './drizzle/codec.js';
import type {
  AgentSessionStateMutation,
  AgentSessionStateWriteResult,
  AgentTurnTerminal,
  SessionChildrenOptions,
  SessionCountOptions,
  SessionCreateInput,
  SessionCronOriginPageOptions,
  SessionHistoryIdentity,
  SessionListOptions,
  SessionPage,
  SessionProjectPreviewOptions,
  SessionProjectRootPageOptions,
  SessionRepository,
  SessionRepositoryOptions,
  SessionRootPageOptions,
  SessionRootSwapInput,
  SessionRootSwapResult,
  SessionSearchOptions,
  SessionAgentDefinitionBackfill,
  SessionTaskAgentBindingBackfill,
  SessionStaleOptions,
  SessionUpdateFields,
  SessionModelSnapshot,
  SessionTitleExpectation,
  SessionWorkspaceRebind,
  StaleSessionCandidate,
  SessionRecord,
  SessionWriteRecord,
} from './contract.js';
import {
  decodeSessionAgentDefinition,
  decodeTaskSessionBinding,
  isCurrentSessionAgentDefinition,
  serializeSessionAgentDefinition,
  serializeTaskSessionBinding,
  toLegacyTaskSessionBinding,
  type SessionAgentDefinition,
  type TaskSessionBinding,
} from './agent-binding.js';
import {
  SessionRootSwapError,
  SessionTitleConflictError,
  SessionUniqueViolation,
} from './contract.js';
import { sessionAgentNamePredicate } from './agent-name-predicate.js';
import { sessionListPredicate } from './drizzle/list-predicates.js';
import {
  INTERNAL_TREE_SESSION_KINDS,
  projectTaskRootPredicate,
  sessionTreePredicate,
} from './filters.js';
import {
  applySessionUpdate,
  isTaskSession,
  normalizeSessionType,
} from './drizzle/normalization.js';
import {
  rebindSessionAgentDefinitionProject,
  rebindSessionRecordWorkspace,
} from './drizzle/workspace-rebind.js';
import {
  decodeCreationCursor,
  decodeRecencyCursor,
  normalizePageLimit,
  sessionCreationPageFromRows,
  sessionPageFromRows,
  sortByRecency,
  type CreationCursor,
  type RecencyCursor,
} from './pagination.js';
import {
  deleteSessionSearchDocument,
  searchSessionContentIds,
  searchSessionIds,
  sessionProjectKeys,
  writeSessionSearchDocument,
} from './search.js';
import { recordFromCreate } from './drizzle/record-create.js';
import { eligible } from '../../projects/sidebar/predicate.js';
import { latestProjectId, relistReturningProject } from './drizzle/project-relist.js';
import {
  recordProjectRemoval,
  sessionNotRemovedFromProject,
} from '../../shared/project-removal.js';
import { listedFirstValues } from '../../shared/project-list-position.js';

export {
  compareAndSetSessionInteractionModeInTransaction,
  readSessionInteractionModeInTransaction,
  transitionSessionInteractionModeInTransaction,
  type EffectiveSessionInteractionMode,
  type SessionInteractionModeTransitionResult,
} from './drizzle/interaction-mode.js';

const DEFAULT_TREE_FILTER: SessionChildrenOptions = {
  archived: false,
  includeHidden: false,
  excludeInternalTreeSessions: true,
};

const SESSION_COLUMN_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ['session_id', 'sessionId'],
  ['record_json', 'recordJson'],
  ['updated_at_ms', 'updatedAtMs'],
  ['columnar_version', 'columnarVersion'],
  ['agent_name', 'agentName'],
  ['runtime', 'runtime'],
  ['session_type', 'sessionType'],
  ['status', 'status'],
  ['archived', 'archived'],
  ['visibility', 'visibility'],
  ['session_kind', 'sessionKind'],
  ['purpose', 'purpose'],
  ['purpose_kind', 'purposeKind'],
  ['origin_cron_id', 'originCronId'],
  ['parent_session_id', 'parentSessionId'],
  ['workspace_dir', 'workspaceDir'],
  ['project_workspace_dir', 'projectWorkspaceDir'],
  ['is_default_workspace', 'isDefaultWorkspace'],
  ['title', 'title'],
  ['created_at_ms', 'createdAtMs'],
  ['error_message', 'errorMessage'],
  ['error_code', 'errorCode'],
  ['extra_data_json', 'extraDataJson'],
  ['project_id', 'projectId'],
  ['history_relative_dir', 'historyRelativeDir'],
];

function sessionColumnList(prefix = ''): string {
  return SESSION_COLUMN_ENTRIES.map(
    ([column, alias]) => `${prefix}${column} AS ${alias}`,
  ).join(', ');
}

const SESSION_COLUMNS = sql.unsafe(sessionColumnList());
const SESSION_COLUMNS_JOINED = sql.unsafe(sessionColumnList('local_runtime_sessions.'));
const RECENCY_ORDER = sql`updated_at_ms DESC, created_at_ms DESC, session_id ASC`;
const AGENT_STATE_COLUMNS = sql`session_id AS sessionId, turn_id AS turnId,
  turn_sequence AS turnSequence, runtime_seq AS runtimeSeq, event_id AS eventId,
  terminal_outcome AS terminalOutcome, updated_at_ms AS updatedAtMs`;

function whereClause(clauses: ReadonlyArray<SqlFragment | undefined>): SqlFragment {
  const active = clauses.filter((clause): clause is SqlFragment => clause !== undefined);
  return active.length > 0 ? sql.and(active) : sql`1=1`;
}

function prepareSessionRead(db: AppDb) {
  return db.prepare<SessionStorageRow>(
    `SELECT ${sessionColumnList()} FROM local_runtime_sessions
      WHERE session_id = ? AND columnar_version = 3`,
  );
}

const sessionReads = new WeakMap<AppDb, ReturnType<typeof prepareSessionRead>>();

/**
 * A Session's Agent, read synchronously for a judgement that cannot wait; null
 * when the Session is missing. The Agent is fixed when the Session is created.
 */
export function readSessionAgentName(db: AppDb, sessionId: string): string | null {
  const row = db.get<{ agentName: string | null }>(
    sql`SELECT agent_name AS agentName FROM local_runtime_sessions
      WHERE session_id = ${sessionId} AND columnar_version = 3`,
  );
  return row ? (row.agentName ?? '') : null;
}

export function createSessionRepository(options: SessionRepositoryOptions): SessionRepository {
  return new DrizzleSessionRepository(options);
}

class DrizzleSessionRepository implements SessionRepository {
  private readonly nowMs: () => number;

  constructor(private readonly options: SessionRepositoryOptions) {
    this.nowMs = options.nowMs ?? Date.now;
  }

  async get(sessionId: string): Promise<SessionRecord | undefined> {
    const db = this.options.db;
    let query = sessionReads.get(db);
    if (!query) {
      query = prepareSessionRead(db);
      sessionReads.set(db, query);
    }
    const row = query.get(sessionId);
    return row ? decodeSessionRow(row) : undefined;
  }

  async getMany(sessionIds: readonly string[]): Promise<Array<SessionRecord | undefined>> {
    if (sessionIds.length === 0) return [];
    const rows = this.options.db.all<SessionStorageRow>(
      sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
        WHERE session_id IN ${sql.in([...sessionIds])} AND columnar_version = 3`,
    );
    const byId = new Map(rows.map((row) => [row.sessionId, decodeSessionRow(row)]));
    return sessionIds.map((sessionId) => byId.get(sessionId));
  }

  async has(sessionId: string): Promise<boolean> {
    return (await this.get(sessionId)) !== undefined;
  }

  async create(input: SessionCreateInput): Promise<SessionRecord> {
    const nowMs = this.nowMs();
    const record = recordFromCreate(input, nowMs);
    const task = isTaskSession(record);
    const definitionInput = task ? (input.agentDefinition ?? input.taskAgentBinding) : undefined;
    const definition = definitionInput
      ? serializeSessionAgentDefinition(definitionInput)
      : undefined;
    assertSessionDefinitionCreate(record, definitionInput, definition);
    const taskBinding =
      task && definitionInput
        ? serializeTaskSessionBinding(toLegacyTaskSessionBinding(definitionInput))
        : undefined;
    try {
      this.options.db.transaction(
        (tx) => {
          // Rows this insert creates rank by creation time; older ones may come back to the list.
          const lastProjectId = latestProjectId(tx);
          insertSessionRow(tx, encodeSessionRow(record, { projectId: input.projectId }));
          if (definition) {
            tx.run(
              sql`INSERT INTO local_runtime_session_agent_definitions (session_id, definition_json)
                VALUES (${record.sessionId}, ${definition.definitionJson})`,
            );
          }
          if (taskBinding) {
            tx.run(
              sql`INSERT INTO local_runtime_task_session_bindings (session_id, definition_json)
                VALUES (${record.sessionId}, ${taskBinding.definitionJson})`,
            );
          }
          writeSessionSearchDocument(tx, record);
          const project = tx.get<{
            projectId: number;
            extraDataJson: string;
            updatedAtMs: number;
          }>(
            sql`SELECT local_runtime_projects.project_id AS projectId,
                local_runtime_projects.extra_data_json AS extraDataJson,
                local_runtime_projects.updated_at_ms AS updatedAtMs
              FROM local_runtime_projects
              INNER JOIN local_runtime_sessions
                ON local_runtime_sessions.project_id = local_runtime_projects.project_id
              WHERE local_runtime_sessions.session_id = ${record.sessionId}
                AND local_runtime_projects.hidden = 1`,
          );
          if (project) {
            // Older removals predate the boundary field. Preserve their hidden
            // history before restoring the project for a newly created session.
            if (!JSON.parse(project.extraDataJson).sidebarRemoval) {
              recordProjectRemoval(tx, project, project.updatedAtMs, record.sessionId);
            }
            const visible = tx.get<{ id: string }>(
              sql`SELECT local_runtime_sessions.session_id AS id
                FROM local_runtime_sessions
                INNER JOIN local_runtime_projects
                  ON local_runtime_sessions.project_id = local_runtime_projects.project_id
                WHERE local_runtime_sessions.session_id = ${record.sessionId}
                  AND ${eligible(true)}`,
            );
            // The removed project comes back with this task and is listed first.
            if (visible) {
              const values = listedFirstValues(tx, nowMs, { unhide: true });
              tx.run(
                sql`UPDATE local_runtime_projects
                  SET listed_at_ms = ${values.listedAtMs}, hidden = ${values.hidden ?? 0},
                    updated_at_ms = ${nowMs}
                  WHERE project_id = ${project.projectId}`,
              );
            }
          } else {
            relistReturningProject(tx, {
              sessionId: record.sessionId,
              lastProjectId,
              nowMs,
              agentInternalWorkspaceDir: this.options.agentInternalWorkspaceDir,
            });
          }
        },
        { behavior: 'immediate' },
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new SessionUniqueViolation(input.sessionId);
      throw error;
    }
    return record;
  }

  async getSessionAgentDefinition(sessionId: string): Promise<SessionAgentDefinition | undefined> {
    const row = this.options.db.get<{ sessionId: string; definitionJson: string }>(
      sql`SELECT session_id AS sessionId, definition_json AS definitionJson
        FROM local_runtime_session_agent_definitions WHERE session_id = ${sessionId}`,
    );
    return row ? decodeSessionAgentDefinition(row) : undefined;
  }

  async backfillSessionAgentDefinitionIfAbsent(
    sessionId: string,
    backfill: SessionAgentDefinitionBackfill,
  ): Promise<SessionAgentDefinition> {
    const serialized = serializeSessionAgentDefinition(backfill.agentDefinition);
    return this.options.db.transaction(
      (tx) => {
        const row = selectRow(tx, sessionId);
        if (!row) throw new Error(`Session does not exist: ${sessionId}`);
        if (!isTaskSession(decodeSessionRow(row))) {
          throw new Error(`Session Agent definition requires a Task Session: ${sessionId}`);
        }
        tx.run(
          sql`INSERT INTO local_runtime_session_agent_definitions (session_id, definition_json)
            VALUES (${sessionId}, ${serialized.definitionJson}) ON CONFLICT DO NOTHING`,
        );
        const definition = tx.get<{ sessionId: string; definitionJson: string }>(
          sql`SELECT session_id AS sessionId, definition_json AS definitionJson
            FROM local_runtime_session_agent_definitions WHERE session_id = ${sessionId}`,
        );
        if (!definition) throw new Error(`Session Agent definition was not created: ${sessionId}`);
        return decodeSessionAgentDefinition(definition);
      },
      { behavior: 'immediate' },
    );
  }

  async replaceSessionAgentDefinitionIfLegacy(
    sessionId: string,
    next: SessionAgentDefinitionBackfill,
  ): Promise<SessionAgentDefinition> {
    const serialized = serializeSessionAgentDefinition(next.agentDefinition);
    return this.options.db.transaction(
      (tx) => {
        const row = selectRow(tx, sessionId);
        if (!row) throw new Error(`Session does not exist: ${sessionId}`);
        if (!isTaskSession(decodeSessionRow(row))) {
          throw new Error(`Session Agent definition requires a Task Session: ${sessionId}`);
        }
        const current = tx.get<{ sessionId: string; definitionJson: string }>(
          sql`SELECT session_id AS sessionId, definition_json AS definitionJson
            FROM local_runtime_session_agent_definitions WHERE session_id = ${sessionId}`,
        );
        if (!current) throw new Error(`Session Agent definition is missing: ${sessionId}`);
        const decoded = decodeSessionAgentDefinition(current);
        if (isCurrentSessionAgentDefinition(decoded.definition)) return decoded;
        tx.run(
          sql`UPDATE local_runtime_session_agent_definitions
            SET definition_json = ${serialized.definitionJson}
            WHERE session_id = ${sessionId}`,
        );
        return { sessionId, definition: next.agentDefinition.definition };
      },
      { behavior: 'immediate' },
    );
  }

  async getTaskAgentBinding(sessionId: string): Promise<TaskSessionBinding | undefined> {
    const row = this.options.db.get<{ sessionId: string; definitionJson: string }>(
      sql`SELECT session_id AS sessionId, definition_json AS definitionJson
        FROM local_runtime_task_session_bindings WHERE session_id = ${sessionId}`,
    );
    return row ? decodeTaskSessionBinding(row) : undefined;
  }

  async backfillTaskAgentBindingIfAbsent(
    sessionId: string,
    backfill: SessionTaskAgentBindingBackfill,
  ): Promise<TaskSessionBinding> {
    const serialized = serializeTaskSessionBinding(backfill.taskAgentBinding);
    return this.options.db.transaction(
      (tx) => {
        const row = selectRow(tx, sessionId);
        if (!row) throw new Error(`Session does not exist: ${sessionId}`);
        if (!isTaskSession(decodeSessionRow(row))) {
          throw new Error(`Task Agent binding requires a Task Session: ${sessionId}`);
        }
        tx.run(
          sql`INSERT INTO local_runtime_task_session_bindings (session_id, definition_json)
            VALUES (${sessionId}, ${serialized.definitionJson}) ON CONFLICT DO NOTHING`,
        );
        const binding = tx.get<{ sessionId: string; definitionJson: string }>(
          sql`SELECT session_id AS sessionId, definition_json AS definitionJson
            FROM local_runtime_task_session_bindings WHERE session_id = ${sessionId}`,
        );
        if (!binding) throw new Error(`Task Agent binding was not created: ${sessionId}`);
        return decodeTaskSessionBinding(binding);
      },
      { behavior: 'immediate' },
    );
  }

  async update(
    sessionId: string,
    fields: SessionUpdateFields,
    expectedModel?: SessionModelSnapshot,
    expectedTitle?: SessionTitleExpectation,
  ): Promise<SessionRecord | undefined> {
    return this.options.db.transaction(
      (tx) => {
        const row = selectRow(tx, sessionId);
        if (!row) return undefined;
        const current = decodeSessionRow(row);
        assertSessionTitleExpectation(current, expectedTitle);
        assertSessionModelSnapshot(current, expectedModel);
        const modelFields = normalizeSessionModelUpdate(current, fields);
        const record = withoutRootAppMode(applySessionUpdate(current, modelFields, this.nowMs()));
        writeRow(tx, row, record);
        // Updates only an existing model receipt; ordinary Agent definitions are never created here.
        syncSessionAgentDefinitionModel(tx, sessionId, modelFields);
        return record;
      },
      { behavior: 'immediate' },
    );
  }

  async rebindWorkspace(
    sessionId: string,
    target: SessionWorkspaceRebind,
  ): Promise<SessionRecord | undefined> {
    return this.options.db.transaction(
      (tx) => {
        const row = selectRow(tx, sessionId);
        if (!row) return undefined;
        const record = rebindSessionRecordWorkspace(decodeSessionRow(row), target);
        // The Project triggers re-derive project_id and both Projects' aggregates from this write.
        writeRow(tx, row, record);
        rebindSessionAgentDefinitionProject(tx, sessionId, target);
        return record;
      },
      { behavior: 'immediate' },
    );
  }

  async detachCronSessions(
    originCronId: string,
    targetSessionId?: string,
  ): Promise<SessionRecord[]> {
    const normalizedCronId = originCronId.trim();
    if (!normalizedCronId) return [];
    const normalizedTargetSessionId = targetSessionId?.trim();
    return this.options.db.transaction(
      (tx) => {
        const rows = tx.all<SessionStorageRow>(
          sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
            WHERE columnar_version = 3 AND ${
              normalizedTargetSessionId
                ? sql`(origin_cron_id = ${normalizedCronId}
                    OR session_id = ${normalizedTargetSessionId})`
                : sql`origin_cron_id = ${normalizedCronId}`
            }
            ORDER BY created_at_ms DESC, session_id ASC`,
        );
        return rows.map((row) => {
          const current = decodeSessionRow(row);
          const detached: SessionRecord = {
            ...current,
            sessionKind: current.sessionKind === 'cron' ? 'conversation' : current.sessionKind,
            purpose: current.purpose?.startsWith('cron:') ? undefined : current.purpose,
            originCronId: undefined,
            // Detaching ownership must not make historical Cron runs look recently active.
            updatedAtMs: current.updatedAtMs,
          };
          writeRow(tx, row, detached);
          return detached;
        });
      },
      { behavior: 'immediate' },
    );
  }

  async upsert(record: SessionWriteRecord): Promise<void> {
    this.writeUpsert(record, false);
  }

  async upsertImportedLegacy(record: SessionWriteRecord): Promise<void> {
    this.writeUpsert(record, true);
  }

  async delete(sessionId: string): Promise<void> {
    this.options.db.transaction(
      (tx) => {
        deleteSessionSearchDocument(tx, sessionId);
        tx.run(sql`DELETE FROM local_runtime_session_agent_state WHERE session_id = ${sessionId}`);
        tx.run(sql`DELETE FROM local_runtime_sessions WHERE session_id = ${sessionId}`);
      },
      { behavior: 'immediate' },
    );
  }

  async touch(sessionId: string, updatedAtMs?: number): Promise<void> {
    this.options.db.run(
      sql`UPDATE local_runtime_sessions SET updated_at_ms = ${updatedAtMs ?? this.nowMs()}
        WHERE session_id = ${sessionId} AND columnar_version = 3`,
    );
  }

  async bindHistoryRelativeDir(
    sessionId: string,
    relativeDir: string,
  ): Promise<string | undefined> {
    return this.options.db.transaction(
      (tx) => {
        const row = tx.get<{ historyRelativeDir: string | null }>(
          sql`SELECT history_relative_dir AS historyRelativeDir FROM local_runtime_sessions
            WHERE session_id = ${sessionId} AND columnar_version = 3`,
        );
        if (!row) return undefined;
        if (row.historyRelativeDir !== null) return row.historyRelativeDir;
        tx.run(
          sql`UPDATE local_runtime_sessions SET history_relative_dir = ${relativeDir}
            WHERE session_id = ${sessionId} AND columnar_version = 3
              AND history_relative_dir IS NULL`,
        );
        return (
          tx.get<{ historyRelativeDir: string | null }>(
            sql`SELECT history_relative_dir AS historyRelativeDir FROM local_runtime_sessions
              WHERE session_id = ${sessionId} AND columnar_version = 3`,
          )?.historyRelativeDir ?? undefined
        );
      },
      { behavior: 'immediate' },
    );
  }

  async swapRoot(input: SessionRootSwapInput): Promise<SessionRootSwapResult> {
    return this.options.db.transaction(
      (tx) => {
        const nextRow = selectRow(tx, input.nextRootSessionId);
        if (!nextRow) throw new SessionRootSwapError('next-root-not-found');
        const next = decodeSessionRow(nextRow);
        if (!isSameSessionAgentName(next.agentName, input.agentName)) {
          throw new SessionRootSwapError('agent-mismatch');
        }
        if (next.runtime !== 'pi-agent') throw new SessionRootSwapError('unsupported-runtime');
        const agentPredicate = sessionAgentNamePredicate(input.agentName);
        const previousRows = tx.all<SessionStorageRow>(
          sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
            WHERE columnar_version = 3
              ${agentPredicate ? sql`AND ${agentPredicate}` : sql.literal('')}
              AND runtime = 'pi-agent'
              AND session_type = 'root'
              AND session_kind NOT IN ${sql.in([...INTERNAL_TREE_SESSION_KINDS, 'channel', 'task'])}
              AND session_id <> ${input.nextRootSessionId}`,
        );
        const previousRoots = sortByRecency(previousRows.map(decodeSessionRow));
        const nowMs = this.nowMs();
        for (const row of previousRows) {
          writeRow(
            tx,
            row,
            applySessionUpdate(
              decodeSessionRow(row),
              {
                sessionType: 'branch',
                archived: true,
                title: input.archivedRootTitle,
                titleSource: 'auto',
                ...(input.linkPreviousRootsToNext
                  ? { parentSessionId: input.nextRootSessionId }
                  : {}),
              },
              nowMs,
            ),
          );
        }
        const nextRoot = withoutRootAppMode(
          applySessionUpdate(
            next,
            {
              sessionType: 'root',
              ...(input.visibility ? { visibility: input.visibility } : {}),
              parentSessionId: null,
              archived: false,
              title: 'Main',
              titleSource: 'auto',
            },
            nowMs,
          ),
        );
        writeRow(tx, nextRow, nextRoot);
        return { previousRoots, nextRoot };
      },
      { behavior: 'immediate' },
    );
  }

  async reparentChildren(
    parentSessionId: string,
    nextParentSessionId: string | null,
  ): Promise<void> {
    this.options.db.transaction(
      (tx) => {
        const nowMs = this.nowMs();
        const rows = tx.all<SessionStorageRow>(
          sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
            WHERE columnar_version = 3 AND parent_session_id = ${parentSessionId}`,
        );
        for (const row of rows) {
          writeRow(
            tx,
            row,
            applySessionUpdate(
              decodeSessionRow(row),
              { parentSessionId: nextParentSessionId },
              nowMs,
            ),
          );
        }
      },
      { behavior: 'immediate' },
    );
  }

  async applyAgentState(input: AgentSessionStateMutation): Promise<AgentSessionStateWriteResult> {
    assertAgentStateMutation(input);
    return this.options.db.transaction(
      (tx) => {
        const row = selectRow(tx, input.sessionId);
        if (!row) return { status: 'not-found' };
        const current = tx.get<AgentStateRow>(
          sql`SELECT ${AGENT_STATE_COLUMNS} FROM local_runtime_session_agent_state
            WHERE session_id = ${input.sessionId}`,
        );
        const decision = decideAgentState(current, input);
        if (decision !== 'apply') return { status: decision };
        writeRow(tx, row, applySessionUpdate(decodeSessionRow(row), input.update, this.nowMs()));
        const stateRow = agentStateRow(current, input, this.nowMs());
        tx.run(
          sql`INSERT INTO local_runtime_session_agent_state (
              session_id, turn_id, turn_sequence, runtime_seq, event_id, terminal_outcome,
              updated_at_ms
            ) VALUES (
              ${stateRow.sessionId}, ${stateRow.turnId}, ${stateRow.turnSequence},
              ${stateRow.runtimeSeq}, ${stateRow.eventId}, ${stateRow.terminalOutcome},
              ${stateRow.updatedAtMs}
            ) ON CONFLICT (session_id) DO UPDATE SET
              turn_id = excluded.turn_id,
              turn_sequence = excluded.turn_sequence,
              runtime_seq = excluded.runtime_seq,
              event_id = excluded.event_id,
              terminal_outcome = excluded.terminal_outcome,
              updated_at_ms = excluded.updated_at_ms`,
        );
        return { status: 'applied' };
      },
      { behavior: 'immediate' },
    );
  }

  async readAgentTurnTerminal(sessionId: string): Promise<AgentTurnTerminal | undefined> {
    return agentTurnTerminal(
      this.options.db.get<AgentStateRow>(
        sql`SELECT ${AGENT_STATE_COLUMNS} FROM local_runtime_session_agent_state
          WHERE session_id = ${sessionId}`,
      ),
    );
  }

  async list(options: SessionListOptions = {}): Promise<SessionRecord[]> {
    const limit = positiveInteger(options.limit);
    const where = listScopePredicate(options, this.internalRootPredicate(options));
    return this.options.db
      .all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
          WHERE ${where ?? sql`1=1`}
          ORDER BY ${RECENCY_ORDER}
          ${limit === undefined ? sql.literal('') : sql`LIMIT ${limit}`}`,
      )
      .map(decodeSessionRow);
  }

  async listHistoryIdentities(): Promise<SessionHistoryIdentity[]> {
    return this.options.db
      .all<{ sessionId: string; createdAtMs: number | null; historyRelativeDir: string | null }>(
        sql`SELECT session_id AS sessionId, created_at_ms AS createdAtMs,
            history_relative_dir AS historyRelativeDir
          FROM local_runtime_sessions
          WHERE columnar_version = 3 AND created_at_ms IS NOT NULL`,
      )
      .map((row) => ({
        sessionId: row.sessionId,
        createdAtMs: row.createdAtMs as number,
        ...(row.historyRelativeDir === null ? {} : { historyRelativeDir: row.historyRelativeDir }),
      }));
  }

  private internalRootPredicate(
    options: SessionListOptions | SessionCountOptions,
  ): SqlFragment | undefined {
    if (!options.excludeInternalDefaultRoots) return undefined;
    const ids = listInternalDefaultRootIds(this.options.db, this.options.agentInternalWorkspaceDir);
    return sql`local_runtime_sessions.session_id NOT IN (
      SELECT value FROM json_each(${JSON.stringify(ids)}))`;
  }

  async count(options: SessionCountOptions = {}): Promise<number> {
    const where = whereClause([sessionListPredicate(options), this.internalRootPredicate(options)]);
    return (
      this.options.db.get<{ total: number }>(
        sql`SELECT count(*) AS total FROM local_runtime_sessions WHERE ${where}`,
      )?.total ?? 0
    );
  }

  async listPage(options: SessionListOptions = {}): Promise<SessionPage> {
    const limit = normalizePageLimit(options.limit);
    const cursor = decodeRecencyCursor(options.cursor);
    const oldestFirst = options.order === 'oldest-updated';
    const where = whereClause([
      listScopePredicate(options, this.internalRootPredicate(options)),
      oldestFirst ? oldestUpdatedCursorPredicate(cursor) : recencyCursorPredicate(cursor),
    ]);
    const order = oldestFirst ? sql`updated_at_ms ASC, session_id ASC` : RECENCY_ORDER;
    const records = this.options.db
      .all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
          WHERE ${where} ORDER BY ${order} LIMIT ${limit + 1}`,
      )
      .map(decodeSessionRow);
    return sessionPageFromRows(records, limit);
  }

  async searchPage(options: SessionSearchOptions = {}): Promise<SessionPage> {
    const keyword = options.keyword?.trim();
    // 传了项目 key 就以它为准，工作目录只给还不认项目 key 的旧调用方用。
    const workspaceDirs = options.projectKeys?.length ? undefined : options.workspaceDirs;
    if (!keyword) return this.recentSearchPage({ ...options, workspaceDirs });
    const search = {
      keyword,
      agentName: options.agentName,
      cursor: options.cursor,
      workspaceDirs,
      projectKeys: options.projectKeys,
      includeArchived: options.includeArchived,
    };
    const limit = normalizePageLimit(options.limit);
    const titlePage = searchSessionIds(this.options.db, { ...search, limit });
    // 标题匹配用完后，接着用消息内容匹配把同一页填满。
    const contentPage = titlePage.hasMore
      ? undefined
      : searchSessionContentIds(this.options.db, {
          ...search,
          limit: limit - titlePage.sessionIds.length,
        });
    const idPage = contentPage
      ? { ...contentPage, sessionIds: [...titlePage.sessionIds, ...contentPage.sessionIds] }
      : titlePage;
    const messageMatches = [
      ...(titlePage.messageMatches ?? []),
      ...(contentPage?.messageMatches ?? []),
    ];
    const rows =
      idPage.sessionIds.length === 0
        ? []
        : this.options.db.all<SessionStorageRow>(
            sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
              WHERE columnar_version = 3
                AND session_id IN ${sql.in([...idPage.sessionIds])}`,
          );
    const byId = new Map(rows.map((row) => [row.sessionId, decodeSessionRow(row)]));
    const records = idPage.sessionIds.map((sessionId) => {
      const record = byId.get(sessionId);
      if (!record) throw new Error(`Session FTS hydration missing for ${sessionId}`);
      return record;
    });
    return {
      sessions: records,
      hasMore: idPage.hasMore,
      ...(idPage.nextCursor ? { nextCursor: idPage.nextCursor } : {}),
      ...(messageMatches.length > 0 ? { messageMatches } : {}),
      projectKeys: sessionProjectKeys(this.options.db, records),
    };
  }

  /** 没有关键词时就是会话列表的最近一页，同样按筛选条件收窄并带上项目 key。 */
  private async recentSearchPage(options: SessionSearchOptions): Promise<SessionPage> {
    const page = await this.listPage({
      agentName: options.agentName,
      archived: options.includeArchived ? undefined : false,
      workspaceDirs: options.workspaceDirs,
      projectKeys: options.projectKeys,
      includeHidden: false,
      excludeSessionKinds: ['peek', 'cron'],
      parentSessionId: null,
      limit: options.limit,
      cursor: options.cursor,
    });
    return { ...page, projectKeys: sessionProjectKeys(this.options.db, page.sessions) };
  }

  async listByCronOriginPage(options: SessionCronOriginPageOptions): Promise<SessionPage> {
    const originCronId = options.originCronId.trim();
    if (!originCronId) return { sessions: [], hasMore: false };
    const limit = normalizePageLimit(options.limit);
    const cursor = decodeCreationCursor(options.cursor, originCronId);
    const where = whereClause([
      sql`columnar_version = 3`,
      sql`origin_cron_id = ${originCronId}`,
      options.archived === undefined
        ? undefined
        : sql`archived = ${options.archived ? 1 : 0}`,
      options.includeHidden === false ? sql`visibility <> 'hidden'` : undefined,
      creationCursorPredicate(cursor),
    ]);
    const records = this.options.db
      .all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
          WHERE ${where}
          ORDER BY created_at_ms DESC, session_id ASC LIMIT ${limit + 1}`,
      )
      .map(decodeSessionRow);
    return sessionCreationPageFromRows(records, limit, originCronId);
  }

  async listStalePiSessions(options: SessionStaleOptions = {}): Promise<StaleSessionCandidate[]> {
    const limit = normalizeStaleLimit(options.limit);
    const where = whereClause([
      sql`columnar_version = 3`,
      sql`runtime = 'pi-agent'`,
      sql`status = 'started'`,
      options.updatedBeforeMs === undefined
        ? undefined
        : sql`updated_at_ms < ${options.updatedBeforeMs}`,
      options.excludedSessionIds?.length
        ? sql`session_id NOT IN ${sql.in([...options.excludedSessionIds])}`
        : undefined,
    ]);
    return this.options.db
      .all<{ sessionId: string; agentName: string | null; updatedAtMs: number }>(
        sql`SELECT session_id AS sessionId, agent_name AS agentName,
            updated_at_ms AS updatedAtMs
          FROM local_runtime_sessions WHERE ${where}
          ORDER BY updated_at_ms ASC, session_id ASC LIMIT ${limit}`,
      )
      .map(({ sessionId, agentName, updatedAtMs }) => ({
        sessionId,
        agentName: agentName ?? '',
        status: 'started',
        updatedAtMs,
      }));
  }

  async listRootPage(options: SessionRootPageOptions): Promise<SessionPage> {
    const limit = normalizePageLimit(options.limit);
    const cursor = decodeRecencyCursor(options.cursor);
    const where = whereClause([
      sql`columnar_version = 3`,
      sessionAgentNamePredicate(options.agentName),
      options.runtime ? sql`runtime = ${options.runtime}` : undefined,
      sql`parent_session_id IS NULL`,
      sessionTreePredicate(options),
      recencyCursorPredicate(cursor),
    ]);
    const records = this.options.db
      .all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
          WHERE ${where} ORDER BY ${RECENCY_ORDER} LIMIT ${limit + 1}`,
      )
      .map(decodeSessionRow);
    return sessionPageFromRows(records, limit);
  }

  async listChildren(parentSessionId: string): Promise<SessionRecord[]> {
    return this.options.db
      .all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
          WHERE columnar_version = 3 AND parent_session_id = ${parentSessionId}
          ORDER BY ${RECENCY_ORDER}`,
      )
      .map(decodeSessionRow);
  }

  async listChildrenMany(
    parentSessionIds: readonly string[],
    options: SessionChildrenOptions = DEFAULT_TREE_FILTER,
  ): Promise<ReadonlyMap<string, readonly SessionRecord[]>> {
    const requested = [...new Set(parentSessionIds.filter(Boolean))];
    const result = new Map<string, SessionRecord[]>();
    if (requested.length === 0) return result;
    const where = whereClause([
      sql`columnar_version = 3`,
      sql`parent_session_id IN ${sql.in(requested)}`,
      sessionTreePredicate(options),
    ]);
    const records = this.options.db
      .all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
          WHERE ${where} ORDER BY parent_session_id ASC, ${RECENCY_ORDER}`,
      )
      .map(decodeSessionRow);
    for (const record of records) {
      const parent = record.parentSessionId;
      if (!parent) continue;
      const values = result.get(parent) ?? [];
      values.push(record);
      result.set(parent, values);
    }
    return result;
  }

  async listProjectRootPage(options: SessionProjectRootPageOptions): Promise<SessionPage> {
    const limit = normalizePageLimit(options.limit);
    const cursor = decodeRecencyCursor(options.cursor);
    const where = whereClause([
      sql`columnar_version = 3`,
      sql`project_id = ${options.projectId}`,
      sessionNotRemovedFromProject(),
      sessionAgentNamePredicate(options.agentName),
      projectTaskRootPredicate(options),
      recencyCursorPredicate(cursor),
    ]);
    const records = this.options.db
      .all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
          WHERE ${where} ORDER BY ${RECENCY_ORDER} LIMIT ${limit + 1}`,
      )
      .map(decodeSessionRow);
    return sessionPageFromRows(records, limit);
  }

  async listProjectRootPreviews(
    projectIds: readonly number[],
    options: SessionProjectPreviewOptions = DEFAULT_TREE_FILTER,
  ): Promise<ReadonlyMap<number, SessionPage>> {
    const requested = [...new Set(projectIds.filter((value) => value > 0))];
    const result = new Map<number, SessionPage>();
    if (requested.length === 0) return result;
    const limit = normalizePageLimit(options.limit);
    const where = whereClause([
      sql`columnar_version = 3`,
      sql`project_id IN ${sql.in(requested)}`,
      sessionNotRemovedFromProject(),
      sessionAgentNamePredicate(options.agentName),
      projectTaskRootPredicate(options),
    ]);
    const rows = this.options.db.all<
      SessionStorageRow & { rootProjectId: number | null; previewRank: number }
    >(
      sql`WITH ranked_project_roots AS (
          SELECT session_id AS sessionId, project_id AS projectId,
            row_number() OVER (
              PARTITION BY project_id
              ORDER BY updated_at_ms DESC, created_at_ms DESC, session_id ASC
            ) AS previewRank
          FROM local_runtime_sessions
          WHERE ${where}
        )
        SELECT ${SESSION_COLUMNS_JOINED}, ranked_project_roots.project_id AS rootProjectId,
          ranked_project_roots.previewRank AS previewRank
        FROM ranked_project_roots
        INNER JOIN local_runtime_sessions
          ON local_runtime_sessions.session_id = ranked_project_roots.sessionId
        WHERE ranked_project_roots.previewRank <= ${limit + 1}`,
    );
    const recordsByProject = new Map<number, SessionRecord[]>();
    for (const row of rows) {
      const { rootProjectId, previewRank } = row;
      if (rootProjectId === null || !Number.isSafeInteger(previewRank) || previewRank <= 0) {
        continue;
      }
      const records = recordsByProject.get(rootProjectId) ?? [];
      records[previewRank - 1] = decodeSessionRow(row);
      recordsByProject.set(rootProjectId, records);
    }
    for (const projectId of requested) {
      const records = (recordsByProject.get(projectId) ?? []).filter(
        (record): record is SessionRecord => record !== undefined,
      );
      result.set(projectId, sessionPageFromRows(records, limit));
    }
    return result;
  }

  private writeUpsert(record: SessionWriteRecord, replaceIdentity: boolean): void {
    const normalizedRecord: SessionRecord = {
      ...record,
      sessionType: normalizeSessionType(record.sessionType),
    };
    this.options.db.transaction(
      (tx) => {
        const existing = selectRow(tx, normalizedRecord.sessionId);
        if (!existing) {
          insertSessionRow(tx, encodeSessionRow(normalizedRecord));
          writeSessionSearchDocument(tx, normalizedRecord);
          return;
        }
        const current = decodeSessionRow(existing);
        const next = replaceIdentity
          ? { ...normalizedRecord, historyRelativeDir: current.historyRelativeDir }
          : {
              ...normalizedRecord,
              runtime: current.runtime,
              sessionKind: current.sessionKind,
              sessionOrigin: current.sessionOrigin,
              originCronId: current.originCronId,
              miniAppOrigin: current.miniAppOrigin,
              createdBySessionId: current.createdBySessionId,
              createdAtMs: current.createdAtMs,
              historyRelativeDir: current.historyRelativeDir,
            };
        writeRow(tx, existing, next);
      },
      { behavior: 'immediate' },
    );
  }
}

function scanLimitPredicate(value: number | undefined): SqlFragment | undefined {
  const limit = positiveInteger(value);
  if (limit === undefined) return undefined;
  return sql`session_id IN (
    SELECT session_id FROM local_runtime_sessions WHERE columnar_version = 3
    ORDER BY updated_at_ms DESC, created_at_ms DESC, session_id ASC LIMIT ${limit})`;
}

function listScopePredicate(
  options: SessionListOptions,
  internalRootFilter?: SqlFragment,
): SqlFragment | undefined {
  const base = whereClause([
    sessionListPredicate(options),
    internalRootFilter,
    scanLimitPredicate(options.scanLimit),
  ]);
  const offset = nonNegativeInteger(options.offset);
  if (offset === 0) return base;
  return sql`(${base} AND session_id NOT IN (
    SELECT session_id FROM local_runtime_sessions WHERE ${base}
    ORDER BY updated_at_ms DESC, created_at_ms DESC, session_id ASC LIMIT ${offset}))`;
}

function recencyCursorPredicate(cursor: RecencyCursor | undefined): SqlFragment | undefined {
  if (!cursor) return undefined;
  return sql`(updated_at_ms < ${cursor.updatedAtMs}
    OR (updated_at_ms = ${cursor.updatedAtMs} AND created_at_ms < ${cursor.createdAtMs})
    OR (updated_at_ms = ${cursor.updatedAtMs} AND created_at_ms = ${cursor.createdAtMs}
      AND session_id > ${cursor.sessionId}))`;
}

function oldestUpdatedCursorPredicate(cursor: RecencyCursor | undefined): SqlFragment | undefined {
  if (!cursor) return undefined;
  return sql`(updated_at_ms > ${cursor.updatedAtMs}
    OR (updated_at_ms = ${cursor.updatedAtMs} AND session_id > ${cursor.sessionId}))`;
}

function creationCursorPredicate(cursor: CreationCursor | undefined): SqlFragment | undefined {
  if (!cursor) return undefined;
  return sql`(created_at_ms < ${cursor.createdAtMs}
    OR (created_at_ms = ${cursor.createdAtMs} AND session_id > ${cursor.sessionId}))`;
}

function positiveInteger(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const normalized = Math.floor(value);
  return normalized > 0 ? normalized : undefined;
}

function nonNegativeInteger(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0;
}

function selectRow(db: AppDb, sessionId: string): SessionStorageRow | undefined {
  return db.get<SessionStorageRow>(
    sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
      WHERE session_id = ${sessionId} AND columnar_version = 3`,
  );
}

function insertSessionRow(db: AppDb, row: SessionStorageRow): void {
  db.run(
    sql`INSERT INTO local_runtime_sessions (
        session_id, record_json, updated_at_ms, columnar_version, agent_name, runtime,
        session_type, status, archived, visibility, session_kind, purpose, purpose_kind,
        origin_cron_id, parent_session_id, workspace_dir, project_workspace_dir,
        is_default_workspace, title, created_at_ms, error_message, error_code,
        extra_data_json, project_id, history_relative_dir
      ) VALUES (
        ${row.sessionId}, ${row.recordJson}, ${row.updatedAtMs}, ${row.columnarVersion},
        ${row.agentName}, ${row.runtime}, ${row.sessionType}, ${row.status}, ${row.archived},
        ${row.visibility}, ${row.sessionKind}, ${row.purpose}, ${row.purposeKind},
        ${row.originCronId}, ${row.parentSessionId}, ${row.workspaceDir},
        ${row.projectWorkspaceDir}, ${row.isDefaultWorkspace}, ${row.title},
        ${row.createdAtMs}, ${row.errorMessage}, ${row.errorCode}, ${row.extraDataJson},
        ${row.projectId}, ${row.historyRelativeDir}
      )`,
  );
}

function writeRow(db: AppDb, existing: SessionStorageRow, record: SessionRecord): void {
  const row = encodeSessionRow(record, {
    preservedRecordJson: existing.recordJson,
    projectId: existing.projectId,
  });
  db.run(
    sql`UPDATE local_runtime_sessions SET
        record_json = ${row.recordJson},
        updated_at_ms = ${row.updatedAtMs},
        columnar_version = ${row.columnarVersion},
        agent_name = ${row.agentName},
        runtime = ${row.runtime},
        session_type = ${row.sessionType},
        status = ${row.status},
        archived = ${row.archived},
        visibility = ${row.visibility},
        session_kind = ${row.sessionKind},
        purpose = ${row.purpose},
        purpose_kind = ${row.purposeKind},
        origin_cron_id = ${row.originCronId},
        parent_session_id = ${row.parentSessionId},
        workspace_dir = ${row.workspaceDir},
        project_workspace_dir = ${row.projectWorkspaceDir},
        is_default_workspace = ${row.isDefaultWorkspace},
        title = ${row.title},
        created_at_ms = ${row.createdAtMs},
        error_message = ${row.errorMessage},
        error_code = ${row.errorCode},
        extra_data_json = ${row.extraDataJson},
        project_id = ${row.projectId},
        history_relative_dir = ${row.historyRelativeDir}
      WHERE session_id = ${record.sessionId}`,
  );
  writeSessionSearchDocument(db, record);
}

function assertSessionDefinitionCreate(
  record: SessionRecord,
  input: SessionCreateInput['agentDefinition'] | undefined,
  serialized: ReturnType<typeof serializeSessionAgentDefinition> | undefined,
): void {
  if (!isTaskSession(record)) return;
  if (!input || !serialized) {
    throw new Error(`Session requires an Agent definition: ${record.sessionId}`);
  }
  if (!isCurrentSessionAgentDefinition(input.definition)) {
    throw new Error(`Session requires a V2 Agent definition: ${record.sessionId}`);
  }
}

function normalizeStaleLimit(value: number | undefined): number {
  return value === undefined ? 100 : Math.min(normalizePageLimit(value, 1000), 1000);
}

function isUniqueViolation(error: unknown): boolean {
  return /UNIQUE constraint failed/iu.test(error instanceof Error ? error.message : String(error));
}

function assertSessionTitleExpectation(
  current: SessionRecord,
  expected: SessionTitleExpectation | undefined,
): void {
  if (!expected) return;
  const matches = [
    [current.title ?? null, expected.title],
    [current.titleSource, expected.source],
    [current.titleReviewState, expected.reviewState],
    [current.titleReviewTurnId ?? null, expected.reviewTurnId],
  ].every(([actual, wanted]) => wanted === undefined || actual === wanted);
  if (!matches) throw new SessionTitleConflictError();
}
