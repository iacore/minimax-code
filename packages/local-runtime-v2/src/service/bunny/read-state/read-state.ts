import { sql } from '../../../infra/db/sql.js';

import type { BunnyDb } from '../../../infra/db/bunny-store.js';
import { invalid, requiredId, requiredState } from './read-state-values.js';

/** One account's read state of one Bunny main conversation. */
export interface BunnyReadStateRecord {
  readonly userId: string;
  readonly sessionId: string;
  /** Desktop's own read structure, kept as sent. */
  readonly stateJson: string;
  readonly revision: number;
  readonly updatedAtMs: number;
  /** Newest reply this state has seen without gaps; 0 when the writer did not say. */
  readonly observedThroughMs: number;
}

export interface BunnyReadStateLookup {
  readonly state?: BunnyReadStateRecord;
  /**
   * The newest reply any account's state of this conversation has seen, 0 with none. A reader
   * whose own state is older treats unrecorded replies up to here as read: they were shown here.
   */
  readonly sessionObservedThroughMs: number;
}

export interface SaveBunnyReadStateInput {
  readonly userId: string;
  readonly sessionId: string;
  readonly stateJson: string;
  /** The revision the caller last read or saved; 0 when it has read none. */
  readonly baseRevision: number;
  readonly observedThroughMs?: number;
}

const READ_STATE_COLUMNS = sql.literal(`
  user_id AS userId,
  session_id AS sessionId,
  state_json AS stateJson,
  revision AS revision,
  updated_at_ms AS updatedAtMs,
  observed_through_ms AS observedThroughMs
`);

/**
 * The per-reply read state behind the "N unread" bar of Bunny's main conversation, one row per
 * (account, conversation). Every desktop build and window on this data directory shares it.
 * A save names the revision it was based on; when another writer got there first nothing is
 * written and the current row comes back so the caller can merge and save again.
 */
export function createBunnyReadStates(options: {
  readonly db: BunnyDb;
  readonly nowMs: () => number;
}) {
  const { db } = options;
  const read = (userId: string, sessionId: string): BunnyReadStateRecord | undefined =>
    db.get<BunnyReadStateRecord>(
      sql`
        SELECT ${READ_STATE_COLUMNS}
        FROM local_runtime_bunny_read_states
        WHERE user_id = ${userId} AND session_id = ${sessionId}
      `,
    );
  return {
    get(userId: string, sessionId: string): BunnyReadStateLookup {
      const session = requiredId(sessionId, 'session_id');
      const state = read(requiredId(userId, 'user_id'), session);
      const newest = db.get<{ value: number | null }>(
        sql`
          SELECT max(observed_through_ms) AS value
          FROM local_runtime_bunny_read_states
          WHERE session_id = ${session}
        `,
      );
      return { ...(state ? { state } : {}), sessionObservedThroughMs: newest?.value ?? 0 };
    },

    save(input: SaveBunnyReadStateInput): { conflict: boolean; state: BunnyReadStateRecord } {
      const userId = requiredId(input.userId, 'user_id');
      const sessionId = requiredId(input.sessionId, 'session_id');
      const stateJson = requiredState(input.stateJson);
      const baseRevision = input.baseRevision;
      if (!Number.isSafeInteger(baseRevision) || baseRevision < 0)
        throw invalid('base_revision must be a non-negative integer');
      const observedThroughMs = input.observedThroughMs ?? 0;
      if (!Number.isSafeInteger(observedThroughMs) || observedThroughMs < 0)
        throw invalid('observed_through_ms must be a non-negative integer');
      return db.transaction((tx) => {
        const current = tx.get<BunnyReadStateRecord>(
          sql`
            SELECT ${READ_STATE_COLUMNS}
            FROM local_runtime_bunny_read_states
            WHERE user_id = ${userId} AND session_id = ${sessionId}
          `,
        );
        // With no row yet (first save, or Bunny initialization cleared it) the save always lands.
        if (current && current.revision !== baseRevision) return { conflict: true, state: current };
        const state: BunnyReadStateRecord = {
          userId,
          sessionId,
          stateJson,
          revision: (current?.revision ?? 0) + 1,
          updatedAtMs: options.nowMs(),
          observedThroughMs,
        };
        tx.run(sql`
          INSERT INTO local_runtime_bunny_read_states
            (user_id, session_id, state_json, revision, updated_at_ms, observed_through_ms)
          VALUES
            (${state.userId}, ${state.sessionId}, ${state.stateJson}, ${state.revision},
             ${state.updatedAtMs}, ${state.observedThroughMs})
          ON CONFLICT (user_id, session_id) DO UPDATE SET
            state_json = excluded.state_json,
            revision = excluded.revision,
            updated_at_ms = excluded.updated_at_ms,
            observed_through_ms = excluded.observed_through_ms
        `);
        return { conflict: false, state };
      });
    },
  };
}

export type BunnyReadStates = ReturnType<typeof createBunnyReadStates>;
