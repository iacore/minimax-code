import type { BunnyDb, BunnyTx } from '../../../infra/db/bunny-store.js';
import { sql } from '../../../infra/db/sql.js';

/** The reserved row that says a Session has a baseline at all; without it the next block is full. */
const DELIVERY_BASELINE_MARKER = 'baseline';

/** The Bunny store or one of its transactions: the baseline lives in `bunny/data/bunny.sqlite`. */
type BaselineDb = BunnyDb | BunnyTx;

/** One delta block's baseline changes: a state to record, or null to forget the entry. */
export type DeliveryBaselineUpdates = ReadonlyMap<string, string | null>;

/**
 * An absorbed change computed from what was delivered: a state to record, null
 * to forget the entry, or undefined to leave it as it is.
 */
export type DeliveryBaselineMerge = (delivered: string | undefined) => string | null | undefined;

/**
 * What each delta block delivered to Bunny's main conversation (spec 9.4), one
 * row per task, ledger entry, space context.md and the UI space. Persisted, so a
 * restart compares against it instead of starting over.
 */
export class DeliveryBaselineRepository {
  constructor(private readonly db: BunnyDb) {}

  /** The delivered states by entry key, or undefined when the Session has no baseline. */
  read(sessionId: string): ReadonlyMap<string, string> | undefined {
    const rows = this.db.all<{ key: string; state: string }>(
      sql`SELECT entry_key AS key, delivered_state AS state FROM local_runtime_bunny_delivery_baseline WHERE session_id = ${sessionId}`,
    );
    if (!rows.some((row) => row.key === DELIVERY_BASELINE_MARKER)) return undefined;
    return new Map(
      rows.filter((row) => row.key !== DELIVERY_BASELINE_MARKER).map((row) => [row.key, row.state]),
    );
  }

  /**
   * Records one delta block once it is in history. An entry recorded after the
   * block was assembled (a write Bunny made itself meanwhile) is newer and kept.
   * A delta block assembled against a baseline that has since been cleared is
   * not recorded: the next block sends the full state.
   */
  advance(
    sessionId: string,
    input: {
      readonly updates: DeliveryBaselineUpdates;
      readonly full: boolean;
      readonly preparedAtMs: number;
      readonly nowMs: number;
    },
  ): boolean {
    return this.db.transaction((tx) => {
      if (!input.full && !hasMarker(tx, sessionId)) return false;
      upsert(tx, {
        sessionId,
        entryKey: DELIVERY_BASELINE_MARKER,
        state: 'v1',
        nowMs: input.nowMs,
      });
      for (const [key, state] of input.updates) {
        if (state === null) {
          tx.run(sql`
            DELETE FROM local_runtime_bunny_delivery_baseline
            WHERE session_id = ${sessionId}
              AND entry_key = ${key}
              AND updated_at_ms <= ${input.preparedAtMs}
          `);
          continue;
        }
        tx.run(sql`
          INSERT INTO local_runtime_bunny_delivery_baseline (session_id, entry_key, delivered_state, updated_at_ms)
          VALUES (${sessionId}, ${key}, ${state}, ${input.nowMs})
          ON CONFLICT (session_id, entry_key) DO UPDATE SET
            delivered_state = excluded.delivered_state,
            updated_at_ms = excluded.updated_at_ms
          WHERE local_runtime_bunny_delivery_baseline.updated_at_ms <= ${input.preparedAtMs}
        `);
      }
      return true;
    });
  }

  /**
   * Records a change Bunny or the system made itself, which is already known and
   * must not come back as news. A Session without a baseline is left alone.
   */
  absorb(
    sessionId: string,
    key: string,
    change: string | null | DeliveryBaselineMerge,
    nowMs: number,
  ): void {
    this.db.transaction((tx) => {
      if (!hasMarker(tx, sessionId)) return;
      const state = typeof change === 'function' ? change(readEntry(tx, sessionId, key)) : change;
      if (state === undefined) return;
      if (state === null) {
        tx.run(sql`
          DELETE FROM local_runtime_bunny_delivery_baseline
          WHERE session_id = ${sessionId} AND entry_key = ${key}
        `);
        return;
      }
      upsert(tx, { sessionId, entryKey: key, state, nowMs });
    });
  }

  /** A segment rebuild or a rewind: the next delta block sends the full state. */
  clear(sessionId: string): void {
    this.db.run(sql`DELETE FROM local_runtime_bunny_delivery_baseline WHERE session_id = ${sessionId}`);
  }
}

/** Bunny initialization clears every baseline in its cleanup transaction (spec 2.3). */
export function clearDeliveryBaselines(tx: BaselineDb): void {
  tx.run(sql`DELETE FROM local_runtime_bunny_delivery_baseline`);
}

/** Every baseline row, for the Bunny initialization backup. */
export function exportDeliveryBaselines(db: BaselineDb) {
  return db.all<{
    sessionId: string;
    entryKey: string;
    deliveredState: string;
    updatedAtMs: number;
  }>(
    sql`
      SELECT session_id AS sessionId, entry_key AS entryKey,
             delivered_state AS deliveredState, updated_at_ms AS updatedAtMs
      FROM local_runtime_bunny_delivery_baseline
    `,
  );
}

function readEntry(db: BaselineDb, sessionId: string, key: string): string | undefined {
  return db.get<{ state: string }>(
    sql`
      SELECT delivered_state AS state FROM local_runtime_bunny_delivery_baseline
      WHERE session_id = ${sessionId} AND entry_key = ${key}
    `,
  )?.state;
}

function hasMarker(db: BaselineDb, sessionId: string): boolean {
  return (
    db.get<{ key: string }>(
      sql`
        SELECT entry_key AS key FROM local_runtime_bunny_delivery_baseline
        WHERE session_id = ${sessionId} AND entry_key = ${DELIVERY_BASELINE_MARKER}
      `,
    ) !== undefined
  );
}

interface BaselineEntry {
  readonly sessionId: string;
  readonly entryKey: string;
  readonly state: string;
  readonly nowMs: number;
}

function upsert(db: BaselineDb, { sessionId, entryKey, state, nowMs }: BaselineEntry) {
  db.run(sql`
    INSERT INTO local_runtime_bunny_delivery_baseline (session_id, entry_key, delivered_state, updated_at_ms)
    VALUES (${sessionId}, ${entryKey}, ${state}, ${nowMs})
    ON CONFLICT (session_id, entry_key) DO UPDATE SET
      delivered_state = excluded.delivered_state,
      updated_at_ms = excluded.updated_at_ms
  `);
}
