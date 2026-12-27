import { createHash } from 'node:crypto';

import { BUNNY_AGENT_NAME } from '@mavis/shared/agent-avatar';

import type { AppDb } from '../../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { decodeDisplayMessage, type MessageStorageRow } from '../repo/codec.js';
import { MessageDataCorruptionError } from '../repo/contract.js';
import type { MessageWriteObserver } from '../repo/write-observers.js';
import { extractSearchDocuments, type SearchDocumentDraft } from './documents.js';
import {
  NO_MEDIA_DESCRIPTIONS,
  type MediaDescriptionSource,
  type MessageSearchIndexOptions,
} from './options.js';
import { defaultSearchTokenizer } from './tokenizer.js';

export interface MessageSearchBackfillResult {
  readonly done: boolean;
  readonly indexed: number;
}

const DELETE_CHUNK = 500;

const MESSAGE_ROW_COLUMNS = sql.literal(`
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

/** Only Bunny's current main conversation is indexed; forks and archived roots are not (15.1). */
export function isSearchIndexedSession(db: AppDb, sessionId: string): boolean {
  return (
    db.get<{ sessionId: string }>(
      sql`SELECT session_id AS sessionId FROM local_runtime_sessions
        WHERE session_id = ${sessionId} AND ${mainSessionPredicate()}
        LIMIT 1`,
    ) !== undefined
  );
}

export function currentMainSessionId(db: AppDb): string | undefined {
  return db.get<{ sessionId: string }>(
    sql`SELECT session_id AS sessionId FROM local_runtime_sessions
      WHERE ${mainSessionPredicate()}
      ORDER BY updated_at_ms DESC
      LIMIT 1`,
  )?.sessionId;
}

/**
 * Session kinds that never turn into a conversation. A cron run can be detached into a
 * conversation and legacy `unknown` rows may be one, so those two stay checked.
 */
const NEVER_CONVERSATION_KINDS: ReadonlySet<string> = new Set(['task', 'peek', 'channel']);

/**
 * The index as an observer of message writes, kept in the write's transaction. It sees
 * Bunny's Sessions of a kind that can become a conversation; those fields never change
 * after creation (Bunny is a reserved built-in agent name), so any other Session never
 * has index rows. The conditions that do change (root, not archived) are checked
 * inside the transaction.
 */
export function createMessageSearchIndexObserver(
  options: MessageSearchIndexOptions = {},
): MessageWriteObserver {
  return {
    observes: (session) =>
      session.agentName === BUNNY_AGENT_NAME && !NEVER_CONVERSATION_KINDS.has(session.sessionKind),
    written: (tx, write) => syncMessageSearchIndex(tx, write.sessionId, write.messageId, options),
    deleted: (tx, deletion) =>
      deleteMessageSearchDocuments(tx, deletion.sessionId, deletion.messageIds, {
        forgetProgress: deletion.sessionDataDeleted === true,
      }),
  };
}

function mainSessionPredicate(): SqlFragment {
  return sql`agent_name = ${BUNNY_AGENT_NAME}
    AND runtime = 'pi-agent'
    AND session_type = 'root'
    AND session_kind = 'conversation'
    AND archived = 0`;
}

/**
 * Rebuilds the documents of one message row inside the caller's write transaction.
 * Unchanged content is skipped, so a streaming rewrite only pays when the text changed.
 * An index failure never fails the message write: it rolls back to its own savepoint
 * and marks the Session for a background rebuild.
 */
export function syncMessageSearchIndex(
  db: AppDb,
  sessionId: string,
  messageId: string,
  options: MessageSearchIndexOptions = {},
): void {
  guarded(db, sessionId, (tx) => {
    if (!isSearchIndexedSession(tx, sessionId)) return;
    const row = tx.get<MessageStorageRow>(
      sql`SELECT ${MESSAGE_ROW_COLUMNS} FROM local_runtime_message_rows
        WHERE session_id = ${sessionId} AND msg_id = ${messageId}`,
    );
    if (row) indexMessageRow(tx, row, options);
  });
}

/**
 * Deletes, in the caller's transaction, the documents of the given messages or, without
 * ids, of the whole Session. Deleting a Session's data also forgets its backfill progress.
 * Any Session that may have been indexed is cleaned, archived former main conversations
 * included.
 */
function deleteMessageSearchDocuments(
  db: AppDb,
  sessionId: string,
  messageIds?: readonly string[],
  options: { readonly forgetProgress?: boolean } = {},
): void {
  if (messageIds?.length === 0) return;
  guarded(db, sessionId, (tx) => {
    if (!messageIds) {
      deleteDocuments(tx, documentIds(tx, sql`session_id = ${sessionId}`));
      if (options.forgetProgress)
        tx.run(sql`DELETE FROM local_runtime_message_search_state WHERE session_id = ${sessionId}`);
      return;
    }
    for (let index = 0; index < messageIds.length; index += DELETE_CHUNK) {
      const chunk = messageIds.slice(index, index + DELETE_CHUNK);
      deleteDocuments(
        tx,
        documentIds(
          tx,
          sql`session_id = ${sessionId} AND ${sql.in('message_id', [...chunk])}`,
        ),
      );
    }
  });
}

/** Bunny initialization empties the whole index (spec 2.3). */
export function clearMessageSearchIndex(db: AppDb): void {
  db.run(sql`DELETE FROM local_runtime_message_search_fts`);
  db.run(sql`DELETE FROM local_runtime_message_search_docs`);
  db.run(sql`DELETE FROM local_runtime_message_search_state`);
}

/**
 * One backfill step of a Session in its own short transaction: indexes the next rows
 * from their current content, so a deleted message is never revived and a newer
 * document is never overwritten. A tokenizer version change restarts from the first row.
 */
export function backfillMessageSearchBatch(
  db: AppDb,
  sessionId: string,
  options: MessageSearchIndexOptions & { readonly batchSize?: number } = {},
): MessageSearchBackfillResult {
  const tokenizer = options.tokenizer ?? defaultSearchTokenizer();
  const batchSize = options.batchSize ?? 100;
  const nowMs = options.nowMs ?? Date.now;
  return db.transaction(
    (tx) => {
      if (!isSearchIndexedSession(tx, sessionId)) return { done: true, indexed: 0 };
      const state = tx.get<{
        readonly sessionId: string;
        readonly tokenizerVersion: string;
        readonly backfilledThroughRowId: number;
        readonly completedAtMs: number | null;
        readonly updatedAtMs: number;
      }>(
        sql`SELECT session_id AS sessionId, tokenizer_version AS tokenizerVersion,
            backfilled_through_row_id AS backfilledThroughRowId,
            completed_at_ms AS completedAtMs, updated_at_ms AS updatedAtMs
          FROM local_runtime_message_search_state
          WHERE session_id = ${sessionId}`,
      );
      const current = state?.tokenizerVersion === tokenizer.version;
      if (state && current && state.completedAtMs !== null) return { done: true, indexed: 0 };
      const cursor = state && current ? state.backfilledThroughRowId : 0;
      const rows = tx.all<MessageStorageRow>(
        sql`SELECT ${MESSAGE_ROW_COLUMNS} FROM local_runtime_message_rows
          WHERE session_id = ${sessionId} AND id > ${cursor}
          ORDER BY id ASC
          LIMIT ${batchSize}`,
      );
      rows.forEach((row) => indexMessageRow(tx, row, { ...options, tokenizer }));
      const done = rows.length < batchSize;
      if (done) deleteOrphanDocuments(tx, sessionId);
      const next = {
        sessionId,
        tokenizerVersion: tokenizer.version,
        backfilledThroughRowId: rows.at(-1)?.id ?? cursor,
        completedAtMs: done ? nowMs() : null,
        updatedAtMs: nowMs(),
      };
      tx.run(
        sql`INSERT INTO local_runtime_message_search_state (
          session_id, tokenizer_version, backfilled_through_row_id, completed_at_ms, updated_at_ms
        ) VALUES (
          ${next.sessionId}, ${next.tokenizerVersion}, ${next.backfilledThroughRowId},
          ${next.completedAtMs}, ${next.updatedAtMs}
        )
        ON CONFLICT (session_id) DO UPDATE SET
          tokenizer_version = excluded.tokenizer_version,
          backfilled_through_row_id = excluded.backfilled_through_row_id,
          completed_at_ms = excluded.completed_at_ms,
          updated_at_ms = excluded.updated_at_ms`,
      );
      return { done, indexed: rows.length };
    },
    { behavior: 'immediate' },
  );
}

/** Removes up to `limit` documents of Sessions that are no longer the main conversation. */
export function purgeMessageSearchOutside(
  db: AppDb,
  keepSessionId: string | undefined,
  limit = DELETE_CHUNK,
): number {
  return db.transaction(
    (tx) => {
      const ids = documentIds(
        tx,
        keepSessionId ? sql`session_id <> ${keepSessionId}` : undefined,
        limit,
      );
      deleteDocuments(tx, ids);
      if (keepSessionId) {
        tx.run(
          sql`DELETE FROM local_runtime_message_search_state WHERE session_id <> ${keepSessionId}`,
        );
      } else {
        tx.run(sql`DELETE FROM local_runtime_message_search_state`);
      }
      return ids.length;
    },
    { behavior: 'immediate' },
  );
}

function indexMessageRow(db: AppDb, row: MessageStorageRow, options: MessageSearchIndexOptions) {
  const tokenizer = options.tokenizer ?? defaultSearchTokenizer();
  const documents = readDrafts(row).map((draft) =>
    resolveDocument(db, row, draft, {
      descriptions: options.descriptions ?? NO_MEDIA_DESCRIPTIONS,
      ...(options.spaces ? { spaces: options.spaces } : {}),
    }),
  );
  const contentHash = createHash('sha256')
    .update(JSON.stringify([tokenizer.version, row.id, row.createdAtMs, documents]))
    .digest('base64url');
  const existing = db.all<{ id: number; contentHash: string }>(
    sql`SELECT id AS id, content_hash AS contentHash FROM local_runtime_message_search_docs
      WHERE session_id = ${row.sessionId} AND message_id = ${row.messageId}`,
  );
  if (
    existing.length === documents.length &&
    existing.every((document) => document.contentHash === contentHash)
  )
    return;
  deleteDocuments(
    db,
    existing.map(({ id }) => id),
  );
  const indexedAtMs = (options.nowMs ?? Date.now)();
  for (const document of documents) {
    const words = tokenizer.words(document.body);
    const inserted = db.get<{ id: number }>(
      sql`INSERT INTO local_runtime_message_search_docs (
        session_id, message_id, part, message_row_id, role, created_at_ms,
        task_id, space_id, asset_id, body, word_offsets, tokenizer_version,
        content_hash, indexed_at_ms
      ) VALUES (
        ${row.sessionId}, ${row.messageId}, ${document.part}, ${row.id},
        ${document.role}, ${row.createdAtMs}, ${document.taskId ?? null},
        ${document.spaceId ?? null}, ${document.assetId ?? null}, ${document.body},
        ${JSON.stringify(words.flatMap((token) => [token.start, token.end]))},
        ${tokenizer.version}, ${contentHash}, ${indexedAtMs}
      ) RETURNING id AS id`,
    );
    if (!inserted) throw new Error('message search document insert returned no row');
    db.run(
      sql`INSERT INTO local_runtime_message_search_fts (rowid, words, chars)
        VALUES (${inserted.id}, ${joinTokens(words)}, ${joinTokens(tokenizer.chars(document.body))})`,
    );
  }
}

function readDrafts(row: MessageStorageRow): SearchDocumentDraft[] {
  try {
    return extractSearchDocuments(decodeDisplayMessage(row));
  } catch (error) {
    // A corrupt row has nothing a person can read back; it is simply not searchable.
    if (error instanceof MessageDataCorruptionError) return [];
    throw error;
  }
}

function resolveDocument(
  db: AppDb,
  row: MessageStorageRow,
  draft: SearchDocumentDraft,
  sources: {
    readonly descriptions: MediaDescriptionSource;
    readonly spaces?: MessageSearchIndexOptions['spaces'];
  },
): SearchDocumentDraft {
  const spaceId =
    draft.spaceId ?? (draft.taskId ? sources.spaces?.sessionSpace(draft.taskId) : undefined);
  const description = draft.assetId
    ? sources.descriptions
        .describe({
          sessionId: row.sessionId,
          messageId: row.messageId,
          assetId: draft.assetId,
        })
        ?.trim()
    : undefined;
  return {
    ...draft,
    ...(spaceId ? { spaceId } : {}),
    ...(description ? { body: `${draft.body}\n${description}` } : {}),
  };
}

function joinTokens(tokens: readonly { readonly text: string }[]): string {
  return tokens.map((token) => token.text).join(' ');
}

function documentIds(db: AppDb, where?: SqlFragment, limit?: number): number[] {
  return db
    .all<{ id: number }>(
      sql`SELECT id AS id FROM local_runtime_message_search_docs
        ${where ? sql`WHERE ${where}` : sql.literal('')}
        ${limit === undefined ? sql.literal('') : sql`LIMIT ${limit}`}`,
    )
    .map(({ id }) => id);
}

function deleteDocuments(db: AppDb, ids: readonly number[]): void {
  for (let index = 0; index < ids.length; index += DELETE_CHUNK) {
    const chunk = ids.slice(index, index + DELETE_CHUNK);
    db.run(sql`DELETE FROM local_runtime_message_search_fts WHERE ${sql.in('rowid', chunk)}`);
    db.run(sql`DELETE FROM local_runtime_message_search_docs WHERE ${sql.in('id', chunk)}`);
  }
}

/** Documents whose message row is gone; only possible after a failed delete. */
function deleteOrphanDocuments(db: AppDb, sessionId: string): void {
  const ids = db
    .all<{ id: number }>(
      sql`SELECT d.id AS id FROM local_runtime_message_search_docs d
        WHERE d.session_id = ${sessionId}
          AND NOT EXISTS (SELECT 1 FROM local_runtime_message_rows m
            WHERE m.session_id = d.session_id
              AND m.msg_id = d.message_id)`,
    )
    .map(({ id }) => id);
  deleteDocuments(db, ids);
}

function guarded(db: AppDb, sessionId: string, run: (tx: AppDb) => void): void {
  try {
    db.transaction((tx) => run(tx));
  } catch {
    markSessionStale(db, sessionId);
  }
}

/** A Session whose index may be out of date is rebuilt by the next backfill. */
function markSessionStale(db: AppDb, sessionId: string): void {
  try {
    db.run(sql`DELETE FROM local_runtime_message_search_state WHERE session_id = ${sessionId}`);
  } catch {
    // Without the index tables there is nothing to mark.
  }
}
