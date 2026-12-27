import type { AppDb } from '../../../../infra/db/client.js';
import { sql } from '../../../../infra/db/sql.js';
import type { SessionRewindCommitInput, SessionRewindCommitResult } from './contracts.js';
import { SESSION_ASSET_INDEX_VERSION } from '../../files/index-policy.js';
import { MessageWriteObservers } from '../repo/write-observers.js';

const NO_OBSERVERS = new MessageWriteObservers();

export function commitSessionRewind(
  db: AppDb,
  nowMs: () => number,
  input: SessionRewindCommitInput,
  writes: MessageWriteObservers = NO_OBSERVERS,
): SessionRewindCommitResult {
  return db.transaction(
    (tx) => {
      const target = requireTargetOrIdempotent(tx, input);
      const deletedMessageIds = target
        ? readDeletedMessageIds(tx, input.sessionId, target.id)
        : [...input.expectedDeletedMessageIds];
      assertExpectedSuffix(input, deletedMessageIds);
      if (target) {
        tx.run(
          sql`DELETE FROM local_runtime_message_rows
            WHERE session_id = ${input.sessionId} AND id >= ${target.id}`,
        );
        if (deletedMessageIds.length > 0) {
          tx.run(
            sql`DELETE FROM local_runtime_session_assets
              WHERE session_id = ${input.sessionId}
                AND ${sql.in('msg_id', [...deletedMessageIds])}`,
          );
        }
        writes.deleted(tx, { sessionId: input.sessionId, messageIds: deletedMessageIds });
      }
      if (input.affectedTurnIds.length > 0) {
        tx.run(
          sql`DELETE FROM local_runtime_token_usage
            WHERE session_id = ${input.sessionId}
              AND ${sql.in('turn_id', [...input.affectedTurnIds])}`,
        );
      }
      const displayRevision = latestDisplayRevision(tx, input.sessionId);
      markAssetIndexCurrent(tx, input.sessionId, displayRevision, nowMs());
      return { deletedMessageIds, displayRevision };
    },
    { behavior: 'immediate' },
  );
}

function requireTargetOrIdempotent(db: AppDb, input: SessionRewindCommitInput) {
  if (!input.fromMessageId.startsWith('msg-user-v1-')) {
    throw new Error(`Rewind target must be a committed user message: ${input.fromMessageId}`);
  }
  const target = db.get<{ id: number; role: string | null }>(
    sql`SELECT id AS id, role AS role FROM local_runtime_message_rows
      WHERE session_id = ${input.sessionId} AND msg_id = ${input.fromMessageId}`,
  );
  if (target?.role === 'user') return target;
  const remaining =
    input.expectedDeletedMessageIds.length === 0
      ? undefined
      : db.get<{ id: number }>(
          sql`SELECT id AS id FROM local_runtime_message_rows
            WHERE session_id = ${input.sessionId}
              AND ${sql.in('msg_id', [...input.expectedDeletedMessageIds])}
            LIMIT 1`,
        );
  if (!remaining) return undefined;
  throw new Error(
    `Rewind target user message not found: ${input.sessionId}/${input.fromMessageId}`,
  );
}

function readDeletedMessageIds(db: AppDb, sessionId: string, targetId: number): string[] {
  return db
    .all<{ messageId: string }>(
      sql`SELECT msg_id AS messageId FROM local_runtime_message_rows
        WHERE session_id = ${sessionId} AND id >= ${targetId}
        ORDER BY id ASC`,
    )
    .map(({ messageId }) => messageId);
}

function assertExpectedSuffix(
  input: SessionRewindCommitInput,
  deletedMessageIds: readonly string[],
): void {
  if (
    deletedMessageIds.length !== input.expectedDeletedMessageIds.length ||
    deletedMessageIds.some(
      (messageId, index) => messageId !== input.expectedDeletedMessageIds[index],
    )
  ) {
    throw new Error(`Display Rewind suffix changed: ${input.sessionId}/${input.fromMessageId}`);
  }
}

function latestDisplayRevision(db: AppDb, sessionId: string): number {
  return (
    db.get<{ id: number }>(
      sql`SELECT id AS id FROM local_runtime_message_rows
        WHERE session_id = ${sessionId}
        ORDER BY id DESC
        LIMIT 1`,
    )?.id ?? 0
  );
}

function markAssetIndexCurrent(
  db: AppDb,
  sessionId: string,
  displayRevision: number,
  indexedAtMs: number,
): void {
  db.run(
    sql`INSERT INTO local_runtime_session_asset_index_state (
      session_id, index_version, indexed_through_message_row_id, indexed_at_ms, status, error_json
    ) VALUES (
      ${sessionId}, ${SESSION_ASSET_INDEX_VERSION}, ${displayRevision}, ${indexedAtMs}, 'ready', NULL
    )
    ON CONFLICT (session_id) DO UPDATE SET
      index_version = excluded.index_version,
      indexed_through_message_row_id = excluded.indexed_through_message_row_id,
      indexed_at_ms = excluded.indexed_at_ms,
      status = excluded.status,
      error_json = excluded.error_json`,
  );
}
