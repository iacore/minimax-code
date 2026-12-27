import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import type { QueueCommittedFact } from '../../session-system/index.js';
import type { TurnClientRequestBinding } from '../admission-contracts.js';
import type { TurnRepository, TurnRepositoryOptions } from './contracts.js';

export function publishQueueFacts(
  options: TurnRepositoryOptions,
  facts: readonly QueueCommittedFact[],
): void {
  try {
    options.priorityFence.publishCommitted(facts);
  } catch {
    // Queue facts project committed state best-effort; authoritative reads converge later.
  }
}

export function persistedTurnConsumesQueuePause(db: AppDb, sessionId: string): boolean {
  const row = db.get<{ inputMetadataJson: string }>(
    sql`SELECT input_metadata_json AS inputMetadataJson
      FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId} AND status = 'accepted'
      ORDER BY accepted_sequence DESC
      LIMIT 1`,
  );
  if (!row) return false;
  try {
    const metadata: unknown = JSON.parse(row.inputMetadataJson);
    return Boolean(
      metadata &&
      typeof metadata === 'object' &&
      !Array.isArray(metadata) &&
      (metadata as Readonly<Record<string, unknown>>).consumeQueuePause === true,
    );
  } catch {
    return false;
  }
}

type Transaction = Parameters<Parameters<TurnRepositoryOptions['db']['transaction']>[0]>[0];
type RepositoryDb = TurnRepositoryOptions['db'] | Transaction;

/**
 * Binds per-item aliases to the Turn that took the primary receipt. An alias already bound
 * to an earlier Turn keeps that first binding, so a retried item never moves.
 */
export function insertReceiptAliases(
  tx: Transaction,
  input: {
    readonly sessionId: string;
    readonly clientRequestId?: string;
    readonly turnId: string;
    readonly receiptAliases?: readonly string[];
  },
): void {
  const aliases = [...new Set(input.receiptAliases ?? [])].filter(
    (alias) => alias.length > 0 && alias !== input.clientRequestId,
  );
  aliases.forEach((clientRequestId, index) => {
    tx.run(
      sql`INSERT INTO local_runtime_turn_ingress_client_requests
          (session_id, client_request_id, turn_id, ordinal)
        VALUES (${input.sessionId}, ${clientRequestId}, ${input.turnId}, ${index + 1})
        ON CONFLICT DO NOTHING`,
    );
  });
}

export function findClientRequestBindings(
  db: RepositoryDb,
  input: Parameters<TurnRepository['findClientRequestBindings']>[0],
): TurnClientRequestBinding[] {
  const prefix = input.clientRequestIdPrefix;
  if (input.clientRequestIds.length === 0 && !prefix) return [];
  const clauses: SqlFragment[] = [];
  if (input.clientRequestIds.length > 0) {
    clauses.push(sql`${sql.in('client_request_id', [...new Set(input.clientRequestIds)])}`);
  }
  // Request IDs have ASCII suffixes. Restrict the range to the prefix inside this Session.
  if (prefix) {
    clauses.push(
      sql`(client_request_id >= ${prefix} AND client_request_id < ${`${prefix}\uffff`})`,
    );
  }
  const requestFilter = sql.or(clauses);
  return db.all<TurnClientRequestBinding>(
    sql`SELECT client_request_id AS clientRequestId, turn_id AS turnId
      FROM local_runtime_turn_ingress_client_requests
      WHERE session_id = ${input.sessionId} AND ${requestFilter}`,
  );
}

export function findLatestTurnActivity(
  db: RepositoryDb,
  sessionId: string,
): Awaited<ReturnType<TurnRepository['findLatestTurnActivity']>> {
  const latest = db.get<{
    turnId: string;
    acceptedAtMs: number;
    completedAtMs: number | null;
  }>(
    sql`SELECT turn_id AS turnId, accepted_at_ms AS acceptedAtMs,
        completed_at_ms AS completedAtMs
      FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId}
      ORDER BY accepted_sequence DESC
      LIMIT 1`,
  );
  if (!latest) return undefined;
  const completedAtMs = latest.completedAtMs ?? undefined;
  return {
    turnId: latest.turnId,
    acceptedAtMs: latest.acceptedAtMs,
    ...(completedAtMs !== undefined ? { completedAtMs } : {}),
    activityAtMs: Math.max(latest.acceptedAtMs, completedAtMs ?? latest.acceptedAtMs),
  };
}

const EXECUTION_TURN_BUSY_REASONS = ['turn', 'send', 'dispatcher'] as const;

export function findLatestExecutionTurn(
  db: RepositoryDb,
  sessionId: string,
): Awaited<ReturnType<TurnRepository['findLatestExecutionTurn']>> {
  const latest = db.get<{
    turnId: string;
    acceptedAtMs: number;
    completedAtMs: number | null;
  }>(
    sql`SELECT turn_id AS turnId, accepted_at_ms AS acceptedAtMs,
        completed_at_ms AS completedAtMs
      FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId}
        AND ${sql.in('source', [...EXECUTION_TURN_BUSY_REASONS])}
      ORDER BY accepted_sequence DESC
      LIMIT 1`,
  );
  if (!latest) return undefined;
  const completedAtMs = latest.completedAtMs ?? undefined;
  return {
    turnId: latest.turnId,
    acceptedAtMs: latest.acceptedAtMs,
    ...(completedAtMs !== undefined ? { completedAtMs } : {}),
  };
}
