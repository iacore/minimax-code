import type { AppDb, PreparedStatement } from '../../infra/db/client.js';
import { sql } from '../../infra/db/sql.js';

export interface QueryCollapseViewState {
  readonly sessionId: string;
  readonly queryKey: string;
  readonly currentTurnId: string;
  readonly forceExpanded: boolean;
  readonly processingStartedAtMs: number;
  readonly processingFinishedAtMs?: number;
  readonly updatedAtMs: number;
}

export interface QueryCollapseState {
  start(input: {
    readonly sessionId: string;
    readonly queryKey: string;
    readonly currentTurnId: string;
  }): Promise<QueryCollapseViewState>;
  finish(input: {
    readonly sessionId: string;
    readonly queryKey: string;
    readonly currentTurnId: string;
    readonly forceExpanded: boolean;
  }): Promise<QueryCollapseViewState | undefined>;
  findByCurrentTurn(
    sessionId: string,
    currentTurnId: string,
  ): Promise<QueryCollapseViewState | undefined>;
  findProcessingByCurrentTurn(
    sessionId: string,
    currentTurnId: string,
  ): Promise<QueryCollapseViewState | undefined>;
  findByKey(sessionId: string, queryKey: string): Promise<QueryCollapseViewState | undefined>;
  listByKeys(input: {
    readonly sessionId: string;
    readonly queryKeys: readonly string[];
  }): Promise<QueryCollapseViewState[]>;
  list(sessionId: string): Promise<QueryCollapseViewState[]>;
  forceExpandForTurn(
    sessionId: string,
    currentTurnId: string,
  ): Promise<QueryCollapseViewState | undefined>;
  recoverUnfinished(): Promise<QueryCollapseViewState[]>;
  deleteSession(sessionId: string): Promise<void>;
}

export interface QueryCollapseStateOptions {
  readonly db: AppDb;
  readonly nowMs?: () => number;
}

interface QueryCollapseRow {
  readonly sessionId: string;
  readonly queryKey: string;
  readonly currentTurnId: string;
  readonly forceExpanded: number;
  readonly processingStartedAtMs: number;
  readonly processingFinishedAtMs: number | null;
  readonly updatedAtMs: number;
}

const QUERY_COLLAPSE_COLUMNS = `
  session_id AS sessionId,
  query_key AS queryKey,
  current_turn_id AS currentTurnId,
  force_expanded AS forceExpanded,
  processing_started_at_ms AS processingStartedAtMs,
  processing_finished_at_ms AS processingFinishedAtMs,
  updated_at_ms AS updatedAtMs
`;

/**
 * Query display sidecar with Turn fencing. It deliberately does not own Turn
 * admission or execution: currentTurnId only prevents stale lifecycle writes.
 */
export function createQueryCollapseState(options: QueryCollapseStateOptions): QueryCollapseState {
  const nowMs = options.nowMs ?? Date.now;
  return {
    start: async (input) => {
      const now = nowMs();
      options.db.run(sql`
        INSERT INTO local_runtime_query_view_states (
          session_id, query_key, current_turn_id, force_expanded,
          processing_started_at_ms, processing_finished_at_ms, updated_at_ms
        ) VALUES (
          ${input.sessionId}, ${input.queryKey}, ${input.currentTurnId}, 0,
          ${now}, NULL, ${now}
        )
        ON CONFLICT (session_id, query_key) DO UPDATE SET
          current_turn_id = excluded.current_turn_id,
          force_expanded = 0,
          processing_started_at_ms = CASE
            WHEN local_runtime_query_view_states.processing_finished_at_ms IS NULL
            THEN local_runtime_query_view_states.processing_started_at_ms
            WHEN local_runtime_query_view_states.processing_finished_at_ms >= local_runtime_query_view_states.processing_started_at_ms
            THEN ${now} - (
              local_runtime_query_view_states.processing_finished_at_ms -
              local_runtime_query_view_states.processing_started_at_ms
            )
            ELSE ${now}
          END,
          processing_finished_at_ms = NULL,
          updated_at_ms = ${now}
      `);
      const state = readByKey(options.db, input.sessionId, input.queryKey);
      if (!state) {
        throw new Error(`Query collapse state missing: ${input.sessionId}/${input.queryKey}`);
      }
      return toState(state);
    },
    finish: async (input) => {
      const now = nowMs();
      const result = options.db.run(sql`
        UPDATE local_runtime_query_view_states
        SET force_expanded = CASE
            WHEN force_expanded = 1 OR ${input.forceExpanded ? 1 : 0} = 1
            THEN 1 ELSE 0 END,
          processing_finished_at_ms = ${now},
          updated_at_ms = ${now}
        WHERE session_id = ${input.sessionId}
          AND query_key = ${input.queryKey}
          AND current_turn_id = ${input.currentTurnId}
          AND processing_finished_at_ms IS NULL
      `);
      if (result.changes === 0) return undefined;
      const state = readByKey(options.db, input.sessionId, input.queryKey);
      return state ? toState(state) : undefined;
    },
    findByCurrentTurn: async (sessionId, currentTurnId) => {
      const state = options.db.get<QueryCollapseRow>(sql`
        SELECT ${sql.literal(QUERY_COLLAPSE_COLUMNS)}
        FROM local_runtime_query_view_states
        WHERE session_id = ${sessionId} AND current_turn_id = ${currentTurnId}
        ORDER BY updated_at_ms DESC, query_key DESC
        LIMIT 1
      `);
      return state ? toState(state) : undefined;
    },
    findProcessingByCurrentTurn: async (sessionId, currentTurnId) => {
      const state = readProcessingByCurrentTurn(options.db, sessionId, currentTurnId);
      return state ? toState(state) : undefined;
    },
    findByKey: async (sessionId, queryKey) => {
      const state = readByKey(options.db, sessionId, queryKey);
      return state ? toState(state) : undefined;
    },
    listByKeys: async (input) => readByKeys(options.db, input),
    list: async (sessionId) =>
      options.db
        .all<QueryCollapseRow>(
          sql`
            SELECT ${sql.literal(QUERY_COLLAPSE_COLUMNS)}
            FROM local_runtime_query_view_states
            WHERE session_id = ${sessionId}
            ORDER BY processing_started_at_ms ASC, query_key ASC
          `,
        )
        .map(toState),
    forceExpandForTurn: async (sessionId, currentTurnId) => {
      const now = nowMs();
      const result = options.db.run(sql`
        UPDATE local_runtime_query_view_states
        SET force_expanded = 1, updated_at_ms = ${now}
        WHERE session_id = ${sessionId} AND current_turn_id = ${currentTurnId}
      `);
      if (result.changes === 0) return undefined;
      const state = readByCurrentTurn(options.db, sessionId, currentTurnId);
      return state ? toState(state) : undefined;
    },
    recoverUnfinished: async () => {
      const unfinished = options.db.all<QueryCollapseRow>(sql`
        SELECT ${sql.literal(QUERY_COLLAPSE_COLUMNS)}
        FROM local_runtime_query_view_states
        WHERE processing_finished_at_ms IS NULL
      `);
      if (unfinished.length === 0) return [];
      const now = nowMs();
      options.db.run(sql`
        UPDATE local_runtime_query_view_states
        SET force_expanded = 1, processing_finished_at_ms = ${now}, updated_at_ms = ${now}
        WHERE processing_finished_at_ms IS NULL
      `);
      return unfinished.map((state) =>
        toState({
          ...state,
          forceExpanded: 1,
          processingFinishedAtMs: now,
          updatedAtMs: now,
        }),
      );
    },
    deleteSession: async (sessionId) => {
      options.db.run(sql`DELETE FROM local_runtime_query_view_states WHERE session_id = ${sessionId}`);
    },
  };
}

function readByCurrentTurn(db: AppDb, sessionId: string, currentTurnId: string) {
  return db.get<QueryCollapseRow>(sql`
    SELECT ${sql.literal(QUERY_COLLAPSE_COLUMNS)}
    FROM local_runtime_query_view_states
    WHERE session_id = ${sessionId} AND current_turn_id = ${currentTurnId}
    ORDER BY updated_at_ms DESC, query_key DESC
    LIMIT 1
  `);
}

const processingQueries = new WeakMap<AppDb, PreparedStatement<QueryCollapseRow>>();

function readProcessingByCurrentTurn(db: AppDb, sessionId: string, currentTurnId: string) {
  let query = processingQueries.get(db);
  if (!query) {
    query = prepareProcessingQuery(db);
    processingQueries.set(db, query);
  }
  return query.get(sessionId, currentTurnId);
}

function prepareProcessingQuery(db: AppDb): PreparedStatement<QueryCollapseRow> {
  return db.prepare<QueryCollapseRow>(`
    SELECT ${QUERY_COLLAPSE_COLUMNS}
    FROM local_runtime_query_view_states
    WHERE session_id = ? AND current_turn_id = ? AND processing_finished_at_ms IS NULL
    ORDER BY updated_at_ms DESC, query_key DESC
    LIMIT 1
  `);
}

function readByKey(db: AppDb, sessionId: string, queryKey: string) {
  return db.get<QueryCollapseRow>(sql`
    SELECT ${sql.literal(QUERY_COLLAPSE_COLUMNS)}
    FROM local_runtime_query_view_states
    WHERE session_id = ${sessionId} AND query_key = ${queryKey}
  `);
}

function readByKeys(
  db: AppDb,
  input: { readonly sessionId: string; readonly queryKeys: readonly string[] },
): QueryCollapseViewState[] {
  const queryKeys = [...new Set(input.queryKeys.filter((queryKey) => queryKey.length > 0))];
  if (queryKeys.length === 0) return [];
  const states = db.all<QueryCollapseRow>(sql`
    SELECT ${sql.literal(QUERY_COLLAPSE_COLUMNS)}
    FROM local_runtime_query_view_states
    WHERE session_id = ${input.sessionId} AND ${sql.in('query_key', queryKeys)}
  `);
  const statesByKey = new Map(states.map((state) => [state.queryKey, state]));
  return queryKeys.flatMap((queryKey) => {
    const state = statesByKey.get(queryKey);
    return state ? [toState(state)] : [];
  });
}

function toState(row: QueryCollapseRow): QueryCollapseViewState {
  return {
    sessionId: row.sessionId,
    queryKey: row.queryKey,
    currentTurnId: row.currentTurnId,
    forceExpanded: row.forceExpanded === 1,
    processingStartedAtMs: row.processingStartedAtMs,
    ...(row.processingFinishedAtMs === null
      ? {}
      : { processingFinishedAtMs: row.processingFinishedAtMs }),
    updatedAtMs: row.updatedAtMs,
  };
}
