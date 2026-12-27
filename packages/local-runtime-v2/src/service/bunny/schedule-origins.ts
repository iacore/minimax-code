import { sql } from '../../infra/db/sql.js';

import type { BunnyDb } from '../../infra/db/bunny-store.js';
import {
  originChannelColumn,
  readOriginChannel,
  type AssignmentOriginChannel,
} from '../session-system/index.js';

/** The IM chat each Bunny schedule was created from, keyed by cron ID. */
export interface BunnyScheduleOriginStore {
  /** Writes the address (replacing an earlier one); a partial address writes nothing. */
  record(cronId: string, originChannel: AssignmentOriginChannel): boolean;
  get(cronId: string): AssignmentOriginChannel | undefined;
}

/**
 * Only address fields reach the row, so a WeChat context token on the caller's
 * object is dropped. A malformed row reads as none: that run stays on the desktop.
 */
export function createBunnyScheduleOriginStore(options: {
  readonly db: BunnyDb;
  readonly nowMs?: () => number;
}): BunnyScheduleOriginStore {
  const nowMs = options.nowMs ?? Date.now;
  const { db } = options;
  return {
    record: (cronId, originChannel) => {
      const address = readOriginChannel(originChannel);
      if (!cronId.trim() || !address) return false;
      const row = { originChannel: originChannelColumn(address), recordedAtMs: nowMs() };
      db.run(sql`
        INSERT INTO local_runtime_bunny_schedule_origins
          (cron_id, origin_channel_json, recorded_at_ms)
        VALUES (${cronId}, ${JSON.stringify(row.originChannel)}, ${row.recordedAtMs})
        ON CONFLICT (cron_id) DO UPDATE SET
          origin_channel_json = excluded.origin_channel_json,
          recorded_at_ms = excluded.recorded_at_ms
      `);
      return true;
    },
    get: (cronId) => {
      const row = db.get<{ originChannel: string }>(
        sql`
          SELECT origin_channel_json AS originChannel
          FROM local_runtime_bunny_schedule_origins
          WHERE cron_id = ${cronId}
        `,
      );
      return row ? readOriginChannel(JSON.parse(row.originChannel)) : undefined;
    },
  };
}
