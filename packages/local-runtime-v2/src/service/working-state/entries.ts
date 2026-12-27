import { sql, type SqlFragment } from '../../infra/db/sql.js';
import {
  WORKING_STATE_KINDS,
  WorkingStateError,
  type WorkingStateActor,
  type WorkingStateAuthor,
  type WorkingStateCloseReason,
  type WorkingStateDb,
  type WorkingStateEntry,
  type WorkingStateKind,
  type WithdrawnWorkingStateEntry,
} from './contracts.js';
import { renderGlobalConstraintExcerpt } from './render.js';

export interface WorkingStateRow {
  id: string;
  kind: WorkingStateKind;
  scope: string;
  text: string;
  replaces: string | null;
  expiresAtMs: number | null;
  supersedes: string | null;
  status: 'active' | 'superseded' | 'done';
  closeReason: WorkingStateCloseReason | null;
  closeNote: string | null;
  sourceSessionId: string | null;
  sourceMessageId: string | null;
  sourceAtMs: number | null;
  author: WorkingStateAuthor;
  inferred: boolean;
  updatedBy: WorkingStateActor;
  handoffAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  closedAtMs: number | null;
  reviewHiddenAtMs: number | null;
}

export type RawWorkingStateRow = Omit<WorkingStateRow, 'inferred'> & {
  inferred: number | boolean;
};

export const WORKING_STATE_ENTRY_COLUMNS = sql.literal(
  'id AS id, kind AS kind, scope AS scope, text AS text, replaces AS replaces, ' +
    'expires_at_ms AS expiresAtMs, supersedes AS supersedes, status AS status, ' +
    'close_reason AS closeReason, close_note AS closeNote, ' +
    'source_session_id AS sourceSessionId, source_message_id AS sourceMessageId, ' +
    'source_at_ms AS sourceAtMs, author AS author, inferred AS inferred, ' +
    'updated_by AS updatedBy, handoff_at_ms AS handoffAtMs, ' +
    'created_at_ms AS createdAtMs, updated_at_ms AS updatedAtMs, ' +
    'closed_at_ms AS closedAtMs, review_hidden_at_ms AS reviewHiddenAtMs',
);

const WORKING_STATE_EVENT_COLUMNS = sql.literal(
  'seq AS seq, entry_id AS entryId, action AS action, actor AS actor, ' +
    'operation_id AS operationId, created_at_ms AS createdAtMs',
);

interface WorkingStateEventRow {
  seq: number;
  entryId: string;
  action: 'add' | 'supersede' | 'close' | 'expire' | 'confirm';
  actor: WorkingStateActor;
  operationId: string | null;
  createdAtMs: number;
}

export function mapWorkingStateRow(row: RawWorkingStateRow): WorkingStateRow {
  return { ...row, inferred: Boolean(row.inferred) };
}

/**
 * Rows a late review refusal has not hidden. A hidden row stays in the table (the local backup
 * keeps it) but is never injected, listed, read or acted on again.
 */
export const visibleWorkingStateEntry: SqlFragment = sql`review_hidden_at_ms IS NULL`;

const MAX_TEXT = 4000;

export function invalid(message: string): never {
  throw new WorkingStateError(400, 'INVALID_ARGUMENTS', message);
}
export function notFound(): never {
  throw new WorkingStateError(404, 'NOT_FOUND', 'Working-state entry not found');
}
export function notActive(id: string): never {
  throw new WorkingStateError(
    409,
    'ENTRY_NOT_ACTIVE',
    `Entry ${id} is no longer active; list the ledger and act on the current entry.`,
  );
}

export function workingStateKind(value: string): WorkingStateKind {
  if (!(WORKING_STATE_KINDS as readonly string[]).includes(value))
    invalid(`kind must be one of ${WORKING_STATE_KINDS.join(', ')}`);
  return value as WorkingStateKind;
}
/** `space:<id>` is only for a `context_gap`; everything else is global (13.2). */
export function workingStateScope(kind: WorkingStateKind, value: string | undefined): string {
  const scope = value?.trim() || 'global';
  if (scope === 'global') return scope;
  if (kind !== 'context_gap' || !/^space:\S+$/u.test(scope))
    invalid('scope is global; space:<id> is only for context_gap');
  return scope;
}

/**
 * A new entry's `space:<id>` must name a space that exists (13.2). A gap on a space that
 * does not exist cannot be closed the documented way — writing the decision into that
 * space's context.md — so it would stay in the ledger for good.
 */
export function requireKnownSpace(db: WorkingStateDb, scope: string): string {
  if (scope === 'global') return scope;
  const spaceId = scope.slice('space:'.length);
  const found = db.get<{ id: string }>(
    sql`SELECT id FROM local_runtime_task_spaces WHERE id = ${spaceId}`,
  );
  if (!found) invalid(`scope names no existing space: ${spaceId}`);
  return scope;
}
export function workingStateText(value: string, field = 'text'): string {
  if (typeof value !== 'string' || !value.trim()) invalid(`${field} must not be empty`);
  if (value.length > MAX_TEXT) invalid(`${field} must not exceed ${MAX_TEXT} characters`);
  return value.trim();
}
export function workingStateCloseReason(
  value: string,
  allowed: readonly WorkingStateCloseReason[] = ['done', 'answered', 'withdrawn'],
): WorkingStateCloseReason {
  if (!(allowed as readonly string[]).includes(value))
    invalid(`close reason must be one of ${allowed.join(', ')}`);
  return value as WorkingStateCloseReason;
}
/** An optional closing note: absent or blank means none. */
export function closeNoteText(value: string | undefined): string | null {
  if (value === undefined || !value.trim()) return null;
  return workingStateText(value, 'note');
}
export function replacesText(
  kind: WorkingStateKind,
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (kind !== 'correction') invalid('replaces is only for correction');
  return workingStateText(value, 'replaces');
}
export function expiry(value: number | null | undefined, nowMs: number): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value <= nowMs)
    invalid('expiresAtMs must be a future Unix ms time');
  return value;
}

/** Present only when set: nullable columns become optional fields. */
function optional<K extends string, V>(key: K, value: V | null | undefined): { [P in K]?: V } {
  return (value === null || value === undefined || value === '' ? {} : { [key]: value }) as {
    [P in K]?: V;
  };
}

function rowSource(row: WorkingStateRow): WorkingStateEntry['source'] {
  if (!row.sourceMessageId) return undefined;
  return {
    ...optional('sessionId', row.sourceSessionId),
    messageId: row.sourceMessageId,
    atMs: row.sourceAtMs ?? row.createdAtMs,
  };
}

/** The closing fields of a row; an active row past its expiry reads as expired. */
function rowClosure(row: WorkingStateRow, nowMs: number) {
  const expiredAt =
    row.status === 'active' && row.expiresAtMs !== null && row.expiresAtMs <= nowMs
      ? row.expiresAtMs
      : undefined;
  if (expiredAt === undefined)
    return {
      status: row.status,
      ...optional('closeReason', row.closeReason),
      ...optional('closeNote', row.closeNote),
      updatedBy: row.updatedBy,
      updatedAtMs: row.updatedAtMs,
      ...optional('closedAtMs', row.closedAtMs),
    };
  return {
    status: 'done' as const,
    closeReason: 'expired' as const,
    updatedBy: 'system' as const,
    updatedAtMs: Math.max(row.updatedAtMs, expiredAt),
    closedAtMs: expiredAt,
  };
}

/**
 * The stored row as callers see it. An active entry past its expiry reads as expired even
 * before the sweep writes it, so a read never shows a stale constraint and never writes.
 */
export function toWorkingStateEntry(row: WorkingStateRow, nowMs: number): WorkingStateEntry {
  const source = rowSource(row);
  return {
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    text: row.text,
    ...optional('replaces', row.replaces),
    ...optional('expiresAtMs', row.expiresAtMs),
    ...optional('supersedes', row.supersedes),
    ...(source ? { source } : {}),
    author: row.author,
    inferred: row.inferred,
    ...optional('handoffAtMs', row.handoffAtMs),
    createdAtMs: row.createdAtMs,
    ...rowClosure(row, nowMs),
  };
}

/** The ledger revision: the sequence of its latest change (11.7). */
export function readWorkingStateRevision(db: WorkingStateDb): number {
  return (
    db.get<{ seq: number | null }>(
      sql`SELECT MAX(seq) AS seq FROM local_runtime_working_state_events`,
    )?.seq ?? 0
  );
}

/** Read-only ledger rows for owners that only render (execution reminder, feedback). */
export function readWorkingStateEntries(db: WorkingStateDb, nowMs: number): WorkingStateEntry[] {
  return db
    .all<RawWorkingStateRow>(
      sql`SELECT ${WORKING_STATE_ENTRY_COLUMNS} FROM local_runtime_working_state_entries
        WHERE review_hidden_at_ms IS NULL
        ORDER BY created_at_ms ASC, id ASC`,
    )
    .map(mapWorkingStateRow)
    .map((row) => toWorkingStateEntry(row, nowMs));
}

/** Entries a late review refusal hid: the delta block tells the model the ones it may have read. */
export function readWithdrawnWorkingStateEntries(db: WorkingStateDb): WithdrawnWorkingStateEntry[] {
  return db
    .all<{ id: string; handoffAtMs: number | null }>(
      sql`SELECT id AS id, handoff_at_ms AS handoffAtMs
        FROM local_runtime_working_state_entries
        WHERE review_hidden_at_ms IS NOT NULL
        ORDER BY created_at_ms ASC, id ASC`,
    )
    .map((row) => ({ id: row.id, carried: row.handoffAtMs !== null }));
}

/** The global-constraint lines a Bunny task's execution reminder carries (13.8). */
export function readGlobalConstraintExcerpt(db: WorkingStateDb, nowMs: number): string[] {
  return renderGlobalConstraintExcerpt(
    db
      .all<RawWorkingStateRow>(
        sql`SELECT ${WORKING_STATE_ENTRY_COLUMNS} FROM local_runtime_working_state_entries
          WHERE status = 'active' AND scope = 'global' AND kind = 'constraint'
            AND review_hidden_at_ms IS NULL`,
      )
      .map(mapWorkingStateRow)
      .map((row) => toWorkingStateEntry(row, nowMs)),
  );
}

/** Empties the ledger and its change events; Bunny initialization runs it (2.3). */
export function clearWorkingStateLedger(tx: WorkingStateDb): void {
  tx.run(sql`DELETE FROM local_runtime_working_state_events`);
  tx.run(sql`DELETE FROM local_runtime_working_state_entries`);
}

/** Every ledger row and event, hidden rows included, for the local backup a reset keeps. */
export function exportWorkingStateLedger(db: WorkingStateDb) {
  return {
    revision: readWorkingStateRevision(db),
    entries: db
      .all<RawWorkingStateRow>(
        sql`SELECT ${WORKING_STATE_ENTRY_COLUMNS} FROM local_runtime_working_state_entries`,
      )
      .map(mapWorkingStateRow),
    events: db.all<WorkingStateEventRow>(
      sql`SELECT ${WORKING_STATE_EVENT_COLUMNS} FROM local_runtime_working_state_events`,
    ),
  };
}

/**
 * The ledger as a diagnostic bundle carries it off this machine: as in the backup, except that
 * a hidden row keeps its fields but not its text. Its text is what a review refused.
 */
export function reportWorkingStateLedger(db: WorkingStateDb) {
  const ledger = exportWorkingStateLedger(db);
  return {
    ...ledger,
    entries: ledger.entries.map((row) =>
      row.reviewHiddenAtMs === null ? row : { ...row, text: '', replaces: null, closeNote: null },
    ),
  };
}
