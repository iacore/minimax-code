import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import {
  readBunnyInitializedAt,
  readBunnyStoreCreatedAt,
  type BunnyDb,
} from '../../../infra/db/bunny-store.js';
import { BUNNY_AGENT_NAME } from '../contracts.js';
import {
  readAssignerBySession,
  readBunnyAssignedSessionIds,
} from '../../session-system/index.js';
import { redactMemorySecrets } from '../../memory-system/secret-redactor.js';
import { conversationToolEvent } from '../../coordinator-text/index.js';
import type { CaptureBatch, MemoryMessage } from './contracts.js';
import { sourcesIn } from './format.js';

interface SessionRow {
  readonly sessionId: string;
  readonly recordJson: string;
  readonly updatedAtMs: number;
  readonly columnarVersion: number;
  readonly agentName: string | null;
  readonly runtime: string | null;
  readonly sessionType: string | null;
  readonly status: string | null;
  readonly archived: number;
  readonly visibility: string;
  readonly sessionKind: string;
  readonly purpose: string | null;
  readonly purposeKind: string;
  readonly originCronId: string | null;
  readonly parentSessionId: string | null;
  readonly workspaceDir: string | null;
  readonly projectWorkspaceDir: string | null;
  readonly isDefaultWorkspace: number;
  readonly title: string | null;
  readonly createdAtMs: number | null;
  readonly errorMessage: string | null;
  readonly errorCode: number | null;
  readonly extraDataJson: string;
  readonly projectId: number | null;
  readonly historyRelativeDir: string | null;
}

interface MessageRow {
  readonly id: number;
  readonly sessionId: string;
  readonly messageId: string;
  readonly role: string | null;
  readonly turnId: string | null;
  readonly source: string | null;
  readonly sourceContextJson: string | null;
  readonly createdAtMs: number;
  readonly dataJson: string;
}

const SESSION_COLUMNS = sql.literal(`
  session_id AS sessionId,
  record_json AS recordJson,
  updated_at_ms AS updatedAtMs,
  columnar_version AS columnarVersion,
  agent_name AS agentName,
  runtime AS runtime,
  session_type AS sessionType,
  status AS status,
  archived AS archived,
  visibility AS visibility,
  session_kind AS sessionKind,
  purpose AS purpose,
  purpose_kind AS purposeKind,
  origin_cron_id AS originCronId,
  parent_session_id AS parentSessionId,
  workspace_dir AS workspaceDir,
  project_workspace_dir AS projectWorkspaceDir,
  is_default_workspace AS isDefaultWorkspace,
  title AS title,
  created_at_ms AS createdAtMs,
  error_message AS errorMessage,
  error_code AS errorCode,
  extra_data_json AS extraDataJson,
  project_id AS projectId,
  history_relative_dir AS historyRelativeDir
`);

const MESSAGE_COLUMNS = sql.literal(`
  id AS id,
  session_id AS sessionId,
  msg_id AS messageId,
  role AS role,
  turn_id AS turnId,
  source AS source,
  source_context_json AS sourceContextJson,
  created_at_ms AS createdAtMs,
  data_json AS dataJson
`);

/** A Session row with the assigner of its task-graph entry, when it has one. */
interface SourceRow {
  readonly session: SessionRow;
  readonly assigner: string | null;
}
function bunnyMemorySourceKind({ session: row, assigner }: SourceRow): 'main' | 'task' | undefined {
  if (assigner === BUNNY_AGENT_NAME) return 'task';
  if (
    row.agentName === BUNNY_AGENT_NAME &&
    assigner === null &&
    !row.originCronId &&
    row.sessionKind === 'conversation' &&
    (row.sessionType === 'root' || Boolean(row.archived))
  )
    return 'main';
  return undefined;
}

export class BunnyMemorySessionSource {
  constructor(
    private readonly db: AppDb,
    /**
     * Bunny database: capture cursors, the initialization / store-created floors, and the
     * assignment tasks that make a Session a Bunny task.
     */
    private readonly bunnyDb: BunnyDb,
    private readonly nowMs = Date.now,
  ) {}
  candidates(): SessionRow[] {
    const assigned = readBunnyAssignedSessionIds(this.bunnyDb);
    return this.sourceRows(
      sql`(agent_name = ${BUNNY_AGENT_NAME} OR session_id IN (SELECT value FROM json_each(${JSON.stringify(assigned)})))`,
    )
      .filter((row) => this.afterInitialization(row.session) && bunnyMemorySourceKind(row))
      .map((row) => row.session);
  }
  /**
   * Session rows from the shared database, each with the assigner of its task. Tasks live in the
   * Bunny store, so the assigner is filled in from there instead of a join.
   */
  private sourceRows(where: SqlFragment): SourceRow[] {
    const rows = this.db.all<SessionRow>(
      sql`
        SELECT ${SESSION_COLUMNS}
        FROM local_runtime_sessions
        WHERE ${where}
        ORDER BY created_at_ms ASC
      `,
    );
    const assigners = rows.length
      ? readAssignerBySession(
          this.bunnyDb,
          rows.map((row) => row.sessionId),
        )
      : new Map<string, string>();
    return rows.map((session) => ({
      session,
      assigner: assigners.get(session.sessionId) ?? null,
    }));
  }
  private sourceRow(sessionId: string): SourceRow | undefined {
    return this.sourceRows(sql`session_id = ${sessionId}`)[0];
  }
  /**
   * The row of a Session that can be a Bunny main conversation. Only Bunny's own
   * Sessions can, so every other Session is ruled out by the shared database
   * alone and the Bunny store is not read for it.
   */
  private mainSourceRow(sessionId: string): SourceRow | undefined {
    return this.sourceRows(
      sql`session_id = ${sessionId} AND agent_name = ${BUNNY_AGENT_NAME}`,
    )[0];
  }
  private afterInitialization(row: SessionRow | undefined): row is SessionRow {
    return Boolean(
      row && row.purpose !== 'bunny-initialized' && (row.createdAtMs ?? 0) >= this.captureFloorMs(),
    );
  }
  /**
   * Sessions older than the Bunny database are never captured: a fresh database has
   * no cursors, so without this floor every old Session would be captured again.
   */
  private captureFloorMs(): number {
    return Math.max(readBunnyInitializedAt(this.bunnyDb), readBunnyStoreCreatedAt(this.bunnyDb));
  }
  cursor(sessionId: string): number {
    return (
      this.bunnyDb.get<{ throughRowId: number }>(
        sql`
          SELECT through_row_id AS throughRowId
          FROM local_runtime_bunny_memory_cursors
          WHERE session_id = ${sessionId}
        `,
      )?.throughRowId ?? 0
    );
  }
  advance(sessionId: string, throughRowId: number): void {
    const insertUpdatedAtMs = this.nowMs();
    const updateUpdatedAtMs = this.nowMs();
    this.bunnyDb.run(sql`
      INSERT INTO local_runtime_bunny_memory_cursors (session_id, through_row_id, updated_at_ms)
      VALUES (${sessionId}, ${throughRowId}, ${insertUpdatedAtMs})
      ON CONFLICT (session_id) DO UPDATE SET
        through_row_id = max(local_runtime_bunny_memory_cursors.through_row_id, ${throughRowId}),
        updated_at_ms = ${updateUpdatedAtMs}
    `);
  }
  batch(
    sessionId: string,
    forgotten: string,
    cursor = this.cursor(sessionId),
    maxBytes = 160_000,
  ): CaptureBatch | undefined {
    const source = this.sourceRow(sessionId);
    if (!source || !this.afterInitialization(source.session)) return undefined;
    const kind = bunnyMemorySourceKind(source);
    if (!kind) return undefined;
    const rows = this.db.all<MessageRow>(
      sql`
        SELECT ${MESSAGE_COLUMNS}
        FROM local_runtime_message_rows
        WHERE session_id = ${sessionId}
        ORDER BY id ASC
      `,
    );
    const filtered = kind === 'main' ? rows.filter(isMainMessage) : taskMessages(rows);
    const pending = filtered.filter((row) => row.id > cursor);
    const { selected, throughRowId: pendingThroughRowId } = selectPendingRows(
      pending,
      cursor,
      maxBytes,
    );
    // Even ignored system/assignment messages are accounted for in the cursor.
    const throughRowId =
      !pending.length || pendingThroughRowId === pending.at(-1)!.id
        ? lastRowId(rows, cursor)
        : pendingThroughRowId;
    if (throughRowId <= cursor) return undefined;
    const context = filtered
      .filter((row) => row.id <= cursor && Buffer.byteLength(projectText(row)) <= maxBytes)
      .slice(-6);
    const forgottenSources = new Set(sourcesIn(forgotten));
    return {
      sessionId,
      throughRowId,
      messages: [...context, ...selected]
        .filter((row) => !forgottenSources.has(`${sessionId}/${row.messageId}`))
        .map((row) => project(row, cursor)),
    };
  }
  latestUser(sessionId: string): MemoryMessage | undefined {
    const row = this.db.get<MessageRow>(
      sql`
        SELECT ${MESSAGE_COLUMNS}
        FROM local_runtime_message_rows
        WHERE session_id = ${sessionId} AND role = 'user' AND source = 'api'
        ORDER BY id DESC
        LIMIT 1
      `,
    );
    return row ? project(row, 0) : undefined;
  }
  requireMain(sessionId: string): void {
    const source = this.mainSourceRow(sessionId);
    const row = source?.session;
    if (
      !row ||
      row.archived ||
      row.sessionType !== 'root' ||
      bunnyMemorySourceKind(source) !== 'main'
    )
      throw new Error('Only active Bunny main conversations can remember');
  }
  readMessage(sessionId: string, messageId: string): string {
    if (!this.candidates().some((row) => row.sessionId === sessionId))
      throw new Error('Not a Bunny memory source');
    const rows = this.db.all<MessageRow>(
      sql`
        SELECT ${MESSAGE_COLUMNS}
        FROM local_runtime_message_rows
        WHERE session_id = ${sessionId}
        ORDER BY id ASC
      `,
    );
    const index = rows.findIndex((row) => row.messageId === messageId);
    if (index < 0) throw new Error('Message not found');
    const allowed =
      bunnyMemorySourceKind(this.sourceRow(sessionId)!) === 'task'
        ? taskMessages(rows)
        : rows.filter(isMainMessage);
    return rows
      .slice(Math.max(0, index - 1), index + 2)
      .filter((row) => allowed.includes(row))
      .map((row) => JSON.stringify(project(row, 0)))
      .join('\n');
  }
}
function selectPendingRows(pending: MessageRow[], cursor: number, maxBytes: number) {
  const selected: MessageRow[] = [];
  let bytes = 0;
  let throughRowId = cursor;
  for (const row of pending) {
    const size = Buffer.byteLength(projectText(row));
    if (selected.length && bytes + size > maxBytes) break;
    throughRowId = row.id;
    // Accept an oversized first message alone; the next row starts another batch.
    selected.push(row);
    bytes += size;
  }
  return { selected, throughRowId };
}
function lastRowId(rows: MessageRow[], fallback: number): number {
  return rows.at(-1)?.id ?? fallback;
}
function isMainMessage(row: MessageRow): boolean {
  if (row.role === 'user') return row.source === 'api' || row.source === 'questionnaire';
  return row.role === 'assistant' || row.role === 'tool' || row.role === 'toolResult';
}
function taskMessages(rows: MessageRow[]): MessageRow[] {
  const allowed = new Set<MessageRow>();
  rows.forEach((row, index) => {
    if (row.role !== 'user' || row.source !== 'api') return;
    allowed.add(row);
    const previous = rows
      .slice(0, index)
      .reverse()
      .find((value) => value.role === 'assistant');
    if (previous) allowed.add(previous);
  });
  return rows.filter((row) => allowed.has(row));
}
function project(row: MessageRow, cursor: number): MemoryMessage {
  return {
    rowId: row.id,
    sessionId: row.sessionId,
    messageId: row.messageId,
    role: row.role ?? '',
    atMs: row.createdAtMs,
    text: redactMemorySecrets(projectText(row)).content,
    processed: row.id <= cursor,
  };
}
function projectText(row: MessageRow): string {
  const data = JSON.parse(row.dataJson) as Record<string, unknown>;
  const content = data.msg_content ?? data.msgContent ?? data.content ?? '';
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  // Questionnaires preserve questions and answers, not just the selected labels.
  if (row.role === 'tool' || row.role === 'toolResult')
    return text.replace(/\s+/gu, ' ').slice(0, 2000);
  if (data.msg_type === 3 || data.msgType === 3) return projectEvent(text);
  return text;
}
function projectEvent(text: string): string {
  try {
    const event = JSON.parse(text) as Record<string, unknown>;
    if (/questionnaire|ask_user/u.test(JSON.stringify(event))) return text;
    return conversationToolEvent(
      String(event.toolName ?? event.tool_name ?? event.eventType ?? '').slice(0, 100),
      text.replace(/\s+/gu, ' ').slice(0, 1600),
    );
  } catch {
    return text.replace(/\s+/gu, ' ').slice(0, 2000);
  }
}
