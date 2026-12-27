import type { AppDb } from '../../../../infra/db/client.js';
import { sql } from '../../../../infra/db/sql.js';
import { MessageDataCorruptionError } from './contract.js';
import type { DisplayMessageRecord } from './contract.js';

/** Lazy legacy display materialization seam consumed by display readers such as Peek. */
export interface MessageDisplayReadiness {
  ensureDisplayReady(sessionId: string): Promise<void>;
}

export function ensureMessageRowsReadyInTransaction(
  db: AppDb,
  sessionId: string,
  nowMs: number,
  write: (message: DisplayMessageRecord, index: number) => void,
): void {
  const marker = db.get<{ sessionId: string }>(
    sql`SELECT session_id AS sessionId FROM local_runtime_message_row_migrations
      WHERE session_id = ${sessionId}`,
  );
  if (marker) return;
  const source = db.get<{ displayMessagesJson: string }>(
    sql`SELECT display_messages_json AS displayMessagesJson
      FROM local_runtime_messages WHERE session_id = ${sessionId}`,
  );
  const messages = source ? parseLegacyMessages(source.displayMessagesJson, sessionId) : [];
  messages.forEach(write);
  db.run(
    sql`INSERT INTO local_runtime_message_row_migrations (session_id, display_rows_backfilled_at_ms)
      VALUES (${sessionId}, ${nowMs})
      ON CONFLICT DO NOTHING`,
  );
  if (source) {
    db.run(
      sql`UPDATE local_runtime_messages SET display_messages_json = '[]'
        WHERE session_id = ${sessionId}`,
    );
  }
}

function parseLegacyMessages(raw: string, sessionId: string): DisplayMessageRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MessageDataCorruptionError(sessionId, 'legacy-display-blob');
  }
  if (!Array.isArray(parsed) || !parsed.every(isObject)) {
    throw new MessageDataCorruptionError(sessionId, 'legacy-display-blob');
  }
  return parsed;
}
function isObject(value: unknown): value is DisplayMessageRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
