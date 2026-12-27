import type { BunnyDb, BunnyTx } from '../../../infra/db/bunny-store.js';
import { sql } from '../../../infra/db/sql.js';
import {
  indexedAttachmentAssetId,
  type MediaDescriptionSource,
  type MessageRepository,
} from '../../session-system/index.js';
import type {
  ResolvedMediaDescription,
  SegmentMediaDescriptionStore,
} from '../../turn-system/index.js';

export interface BunnyMediaDescriptionRow {
  readonly sessionId: string;
  readonly messageId: string;
  readonly assetId: string;
  readonly description: string;
  readonly seen: boolean;
  readonly compactionId: string;
}

/**
 * Media descriptions in the Bunny store, keyed by (session, message ID, asset ID).
 * A later compaction that describes the same attachment replaces the line.
 * The compactor names an attachment by its path; the row takes the asset ID the
 * message's own attachment carries, the one its search index line uses (15.2).
 */
export function createBunnyMediaDescriptionRepository(options: {
  readonly db: BunnyDb;
  /** Display messages; without them the compactor's name is kept as the asset ID. */
  readonly messages?: Pick<MessageRepository, 'get'>;
  readonly nowMs?: () => number;
}): Required<SegmentMediaDescriptionStore> & {
  list(sessionId: string): readonly BunnyMediaDescriptionRow[];
} {
  const nowMs = options.nowMs ?? Date.now;
  const { db } = options;
  const list = (sessionId: string): readonly BunnyMediaDescriptionRow[] =>
    db
      .all<{
        sessionId: string;
        messageId: string;
        assetId: string;
        description: string;
        seen: number | boolean;
        compactionId: string;
      }>(
        sql`
          SELECT session_id AS sessionId, message_id AS messageId, asset_id AS assetId,
                 description AS description, seen AS seen, compaction_id AS compactionId
          FROM local_runtime_bunny_media_descriptions
          WHERE session_id = ${sessionId}
          ORDER BY message_id, asset_id
        `,
      )
      .map((row) => ({ ...row, seen: Number(row.seen) === 1 }));
  return {
    upsert: async (sessionId, described, compactionId) => {
      if (described.length === 0) return;
      const items = await Promise.all(
        described.map((item) => withIndexedAssetId(options.messages, sessionId, item)),
      );
      const now = nowMs();
      db.transaction((tx) => {
        for (const item of items) {
          tx.run(sql`
            INSERT INTO local_runtime_bunny_media_descriptions
              (session_id, message_id, asset_id, description, seen, compaction_id, created_at_ms, updated_at_ms)
            VALUES
              (${sessionId}, ${item.messageId}, ${item.assetId}, ${item.description},
               ${item.seen ? 1 : 0}, ${compactionId}, ${now}, ${now})
            ON CONFLICT (session_id, message_id, asset_id) DO UPDATE SET
              description = excluded.description,
              seen = excluded.seen,
              compaction_id = excluded.compaction_id,
              updated_at_ms = excluded.updated_at_ms
          `);
        }
      });
    },
    list,
    describedAssets: async (sessionId) =>
      new Map(list(sessionId).map((row) => [row.assetId, row.description])),
  };
}

/**
 * The stored descriptions the conversation search index appends to an attachment's
 * file-name line (spec 12.6); without one the line is the file name.
 */
export function storedMediaDescriptions(db: BunnyDb): MediaDescriptionSource {
  return {
    describe: (key) => {
      try {
        return db.get<{ description: string }>(
          sql`
            SELECT description AS description FROM local_runtime_bunny_media_descriptions
            WHERE session_id = ${key.sessionId}
              AND message_id = ${key.messageId}
              AND asset_id = ${key.assetId}
          `,
        )?.description;
      } catch {
        // A description is a supplement; the file name line stands without it.
        return undefined;
      }
    },
  };
}

/** Rows per insert statement, well below SQLite's bound-variable limit. */
const RESTORE_CHUNK = 100;

interface MediaDescriptionRecord {
  readonly sessionId: string;
  readonly messageId: string;
  readonly assetId: string;
  readonly description: string;
  readonly seen: boolean;
  readonly compactionId: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

/**
 * The media descriptions' part of a Bunny reset. Only Bunny's segment compaction writes
 * them, so a reset backs up and clears them all; clearing and restoring join the caller's
 * Bunny-store transaction.
 */
export function createMediaDescriptionReset(db: BunnyDb) {
  return {
    snapshot: (): MediaDescriptionRecord[] =>
      db
        .all<{
          sessionId: string;
          messageId: string;
          assetId: string;
          description: string;
          seen: number | boolean;
          compactionId: string;
          createdAtMs: number;
          updatedAtMs: number;
        }>(
          sql`
            SELECT session_id AS sessionId, message_id AS messageId, asset_id AS assetId,
                   description AS description, seen AS seen, compaction_id AS compactionId,
                   created_at_ms AS createdAtMs, updated_at_ms AS updatedAtMs
            FROM local_runtime_bunny_media_descriptions
          `,
        )
        .map((row) => ({ ...row, seen: Number(row.seen) === 1 })),
    clear: (tx: BunnyTx) => {
      tx.run(sql`DELETE FROM local_runtime_bunny_media_descriptions`);
    },
    /** Puts back the rows a backup recorded; a row with the same key that exists now is kept. */
    restore: (tx: BunnyTx, rows: readonly MediaDescriptionRecord[] = []) => {
      for (let start = 0; start < rows.length; start += RESTORE_CHUNK)
        tx.run(sql`
          INSERT INTO local_runtime_bunny_media_descriptions
            (session_id, message_id, asset_id, description, seen, compaction_id, created_at_ms, updated_at_ms)
          VALUES ${sql.csv(
            rows.slice(start, start + RESTORE_CHUNK).map(
              (row) => sql`(${row.sessionId}, ${row.messageId}, ${row.assetId}, ${row.description},
                ${row.seen ? 1 : 0}, ${row.compactionId}, ${row.createdAtMs}, ${row.updatedAtMs})`,
            ),
          )}
          ON CONFLICT DO NOTHING
        `);
    },
  };
}

async function withIndexedAssetId(
  messages: Pick<MessageRepository, 'get'> | undefined,
  sessionId: string,
  item: ResolvedMediaDescription,
): Promise<ResolvedMediaDescription> {
  if (!messages) return item;
  try {
    const message = await messages.get(sessionId, item.messageId);
    const assetId = message && indexedAttachmentAssetId(message, item.assetId);
    return assetId ? { ...item, assetId } : item;
  } catch {
    return item;
  }
}
