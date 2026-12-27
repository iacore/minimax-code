import type { AppDb } from '../../../../infra/db/client.js';
import { sql } from '../../../../infra/db/sql.js';

export function ensureQueueRowsReadyInTransaction(
  db: AppDb,
  sessionId: string,
  nowMs: number,
): void {
  const marker = db.get<{ sessionId: string }>(
    sql`SELECT session_id AS sessionId FROM local_runtime_queue_row_migrations WHERE session_id = ${sessionId}`,
  );
  if (marker) return;
  db.run(
    sql`INSERT INTO local_runtime_queue_row_migrations (session_id, queue_rows_backfilled_at_ms)
      VALUES (${sessionId}, ${nowMs})
      ON CONFLICT DO NOTHING`,
  );
}
