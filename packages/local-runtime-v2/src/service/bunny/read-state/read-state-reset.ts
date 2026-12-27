import type { BunnyDb, BunnyTx } from '../../../infra/db/bunny-store.js';
import { sql } from '../../../infra/db/sql.js';

/** Bunny initialization backs the read states up with the rest of its data and clears them. */
export function bunnyReadStateResetOwner(db: BunnyDb) {
  return {
    name: 'readStates',
    snapshot: () =>
      db.all(
        sql`SELECT user_id AS userId, session_id AS sessionId, state_json AS stateJson,
              revision, updated_at_ms AS updatedAtMs, observed_through_ms AS observedThroughMs
          FROM local_runtime_bunny_read_states`,
      ),
    clear: (tx: BunnyTx) => {
      tx.run(sql`DELETE FROM local_runtime_bunny_read_states`);
    },
  };
}
