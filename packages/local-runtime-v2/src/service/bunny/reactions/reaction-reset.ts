import type { BunnyDb, BunnyTx } from '../../../infra/db/bunny-store.js';
import { sql } from '../../../infra/db/sql.js';

/** Bunny initialization backs the reactions up with the rest of its data and clears them. */
export function bunnyMessageReactionResetOwner(db: BunnyDb) {
  return {
    name: 'messageReactions',
    snapshot: () =>
      db.all(
        sql`SELECT session_id AS sessionId, message_id AS messageId, part_id AS partId, emoji, updated_at_ms AS updatedAtMs
          FROM local_runtime_bunny_message_reactions`,
      ),
    clear: (tx: BunnyTx) => {
      tx.run(sql`DELETE FROM local_runtime_bunny_message_reactions`);
    },
  };
}
