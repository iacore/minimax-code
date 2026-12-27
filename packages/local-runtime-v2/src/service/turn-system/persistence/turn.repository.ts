

import type { PreparedStatement } from '../../../infra/db/client.js';
import { isDeletionOwnerKind } from '../../../infra/db/schema/turn.js';
import { sql } from '../../../infra/db/sql.js';
import {
  COMPACTION_DELETING_OWNER_KIND,
  DELETION_FENCE_EXPIRES_AT_MS,
  MAINTENANCE_DELETING_OWNER_KIND,
  MAINTENANCE_OWNER_KIND,
  recoverDeadLegacyOwnerInTransaction,
  recoverExpiredInTransaction,
  recoverProcessRestartInTransaction,
  shouldRecoverStalledLegacyTurnLease,
  type LegacyTurnLeaseObservation,
  SESSION_DELETION_OWNER_KIND,
  TURN_DELETING_OWNER_KIND,
  type TurnProcessRestartRecoveryInput,
} from './turn-lease-recovery.js';
import type {
  AdmitTurnInput,
  AdmitTurnResult,
  SessionDeletionState,
  TurnRecoveryTerminalFact,
  TurnRepository,
  TurnRepositoryOptions,
} from './contracts.js';
import type { QueueCommittedFact } from '../../session-system/index.js';
import {
  pendingSettlementOf,
  recoverAdmissionPendingSettlementInTransaction,
  recoverPendingSettlementInTransaction,
  releaseOrPromoteDeletionFence,
  samePendingSettlement,
  type PendingSettlement,
} from './pending-settlement-recovery.js';
import { createPluginHookSessionPersistence } from './plugin-hook-session.repository.js';
import {
  findClientRequestBindings,
  findLatestExecutionTurn,
  findLatestTurnActivity,
  insertReceiptAliases,
  persistedTurnConsumesQueuePause,
  publishQueueFacts,
} from './turn-ingress-persistence.js';
import { sequentialUuid } from '@mavis/shared/sequential-id';

interface SessionLockRow {
  readonly sessionId: string;
  readonly ownerId: string;
  readonly ownerKind: string;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
}

interface TurnIngressRow {
  readonly turnId: string;
  readonly sessionId: string;
  readonly busyReason: string;
  readonly clientRequestId: string | null;
  readonly claimId: string | null;
  readonly claimSource: string | null;
  readonly queueItemIdsJson: string | null;
  readonly inputJson: string;
  readonly status: string;
  readonly acceptedAtMs: number;
  readonly acceptedSequence: number | null;
  readonly completedAtMs: number | null;
  readonly queueAcknowledgedAtMs: number | null;
  readonly inputDigest: string | null;
  readonly inputMetadataJson: string;
}

const SESSION_LOCK_COLUMNS = sql.literal(
  'session_id AS sessionId, owner_id AS ownerId, owner_kind AS ownerKind, acquired_at_ms AS acquiredAtMs, expires_at_ms AS expiresAtMs',
);
const TURN_INGRESS_COLUMNS_SQL =
  'turn_id AS turnId, session_id AS sessionId, source AS busyReason, client_request_id AS clientRequestId, claim_id AS claimId, claim_source AS claimSource, queue_item_ids_json AS queueItemIdsJson, input_json AS inputJson, status AS status, accepted_at_ms AS acceptedAtMs, accepted_sequence AS acceptedSequence, completed_at_ms AS completedAtMs, queue_acknowledged_at_ms AS queueAcknowledgedAtMs, input_digest AS inputDigest, input_metadata_json AS inputMetadataJson';
const TURN_INGRESS_COLUMNS = sql.literal(TURN_INGRESS_COLUMNS_SQL);

const DEFAULT_LEASE_MS = 30 * 60 * 1_000;
export function createTurnRepository(options: TurnRepositoryOptions): TurnRepository {
  const nowMs = options.nowMs ?? Date.now;
  const makeLeaseId = options.makeLeaseId ?? (() => `turn-lease:${sequentialUuid()}`);
  const makeDeletionOwnerId =
    options.makeDeletionOwnerId ?? (() => `session-delete:${sequentialUuid()}`);
  const isLeaseOwnerAlive: (ownerId: string) => boolean | undefined =
    options.isLeaseOwnerAlive ?? (() => undefined);
  const isLeaseOwnerCurrent = options.isLeaseOwnerCurrent ?? (() => true);
  const leaseMs = Math.max(1, Math.floor(options.leaseMs ?? DEFAULT_LEASE_MS));
  const pendingSettlements = new Map<string, PendingSettlement>();
  const legacyTurnLeaseObservations = new Map<string, LegacyTurnLeaseObservation>();
  const pluginHookSessionPersistence = createPluginHookSessionPersistence(options.db, nowMs);

  return {
    tryAcquireSessionMaintenance: async (sessionId) =>
      options.db.transaction(
        (tx) => {
          const now = nowMs();
          const rejection = options.sessionAdmission.rejectionInTransaction(tx, { sessionId });
          if (rejection) return undefined;
          const recovery = recoverExpiredInTransaction(tx, sessionId, now);
          if (findSessionLock(tx, sessionId)) return undefined;
          const leaseId = makeLeaseId();
          tx.run(
            sql`INSERT INTO local_runtime_session_locks
                (session_id, owner_id, owner_kind, acquired_at_ms, expires_at_ms)
              VALUES (${sessionId}, ${leaseId}, ${MAINTENANCE_OWNER_KIND}, ${now}, ${now + leaseMs})`,
          );
          return withRecoveredTerminalFacts(
            {
              sessionId,
              leaseId,
              renewAfterMs: Math.max(1, Math.floor(leaseMs / 2)),
            },
            recovery.terminalFacts,
          );
        },
        { behavior: 'immediate' },
      ),
    renewSessionMaintenance: async (lease) => {
      const now = nowMs();
      const updated = options.db.run(
        sql`UPDATE local_runtime_session_locks
          SET expires_at_ms = ${now + leaseMs}
          WHERE session_id = ${lease.sessionId} AND owner_id = ${lease.leaseId}
            AND ${sql.in('owner_kind', [MAINTENANCE_OWNER_KIND, MAINTENANCE_DELETING_OWNER_KIND])}
            AND expires_at_ms > ${now}`,
      );
      return updated.changes === 1;
    },
    releaseSessionMaintenance: (lease) => releaseSessionMaintenanceLease(options, nowMs, lease),
    admit: (input) =>
      admitRepositoryTurn(options, input, {
        pendingSettlements,
        nowMs,
        makeLeaseId,
        leaseMs,
      }),
    renew: async ({ sessionId, leaseId }) => {
      const now = nowMs();
      const updated = options.db.run(
        sql`UPDATE local_runtime_session_locks
          SET expires_at_ms = ${now + leaseMs}
          WHERE session_id = ${sessionId} AND owner_id = ${leaseId} AND expires_at_ms > ${now}`,
      );
      return updated.changes === 1;
    },
    settle: async (input) => {
      const pending = pendingSettlementOf(input);
      try {
        const committed = options.db.transaction(
          (tx) => {
            const completedAtMs = nowMs();
            const result = settleInTransaction(tx, input, completedAtMs);
            const facts =
              result.status === 'settled'
                ? options.priorityFence.settledInTransaction(tx, {
                    sessionId: input.sessionId,
                    triggerTurnId: input.turnId,
                    ...(input.queuePauseCause ? { cause: input.queuePauseCause } : {}),
                    pausedAtMs: completedAtMs,
                  })
                : [];
            return { result, facts };
          },
          { behavior: 'immediate' },
        );
        if (samePendingSettlement(pendingSettlements.get(input.sessionId), pending)) {
          pendingSettlements.delete(input.sessionId);
        }
        publishQueueFacts(options, committed.facts);
        return committed.result;
      } catch (error) {
        pendingSettlements.set(input.sessionId, pending);
        throw error;
      }
    },
    recoverExpired: async (sessionId) =>
      options.db.transaction((tx) => recoverExpiredInTransaction(tx, sessionId, nowMs()), {
        behavior: 'immediate',
      }),
    recoverProcessRestart: (input) =>
      recoverRepositoryProcessRestart(
        options,
        {
          ...input,
          completedAtMs: nowMs(),
          isLeaseOwnerAlive,
          makeDeletionOwnerId,
        },
        legacyTurnLeaseObservations,
      ),
    beginSessionDeletion: async (sessionId) => {
      const pending = pendingSettlements.get(sessionId);
      const result = options.db.transaction(
        (tx) => {
          const now = nowMs();
          if (pending) recoverPendingSettlementInTransaction(tx, pending, now);
          return beginSessionDeletionInTransaction(tx, {
            sessionId,
            now,
            makeDeletionOwnerId,
            isLeaseOwnerAlive,
            isLeaseOwnerCurrent,
          });
        },
        { behavior: 'immediate' },
      );
      if (pendingSettlements.get(sessionId) === pending) pendingSettlements.delete(sessionId);
      return result;
    },
    readSessionDeletion: async (sessionId) => readSessionDeletionState(options.db, sessionId),
    abandonSessionDeletion: async (sessionId) =>
      options.db.transaction((tx) => abandonSessionDeletionInTransaction(tx, sessionId), {
        behavior: 'immediate',
      }),
    isSessionDeleting: async (sessionId) =>
      options.sessionAdmission.rejectionInTransaction(options.db, { sessionId }) ===
        'session-deleting' ||
      isDeletionOwnerKind(findSessionLock(options.db, sessionId)?.ownerKind),
    deleteSessionData: (sessionId) => deleteTurnSessionData(options, pendingSettlements, sessionId),
    completeSessionDeletion: (sessionId) =>
      completeTurnSessionDeletion(options, sessionId, isLeaseOwnerCurrent),
    findReceipt: (turnId) => findTurnReceipt(options, turnId),
    findActiveTurn: async (sessionId) =>
      findActiveTurn(options.db, sessionId, nowMs(), (ownerId) =>
        isOwnedByOtherLiveRuntime(ownerId, { isLeaseOwnerAlive, isLeaseOwnerCurrent }),
      ),
    findLatestTurnActivity: async (sessionId) => findLatestTurnActivity(options.db, sessionId),
    findLatestExecutionTurn: async (sessionId) => findLatestExecutionTurn(options.db, sessionId),
    findPreviousTurnStartedAt: async (sessionId, turnId) =>
      findPreviousTurnStartedAt(options.db, sessionId, turnId),
    ...pluginHookSessionPersistence,
    findSteeringReceipt: (input) => findSteeringReceipt(options, input),
    reserveSteeringReceipt: (input) => reserveSteeringReceipt(options, input),
    releaseSteeringReceipt: (input) => releaseSteeringReceipt(options, input),
    findClientRequestBindings: async (input) => findClientRequestBindings(options.db, input),
    revokeAdmission: (input) => revokeAdmission(options, input, nowMs()),
    isAcceptedInTransaction: (db, query) => Boolean(findAcceptedQueueTurn(db, query)),
    markAcknowledgedInTransaction: (db, query) => {
      const receipt = findAcceptedQueueTurn(db, query);
      if (!receipt) {
        throw new Error(`Queue claim is not accepted: ${query.sessionId}/${query.claimId}`);
      }
      db.run(
        sql`UPDATE local_runtime_turn_ingress SET queue_acknowledged_at_ms = ${nowMs()}
          WHERE turn_id = ${receipt.turnId}`,
      );
    },
  };
}

async function admitRepositoryTurn(
  options: TurnRepositoryOptions,
  input: AdmitTurnInput,
  dependencies: {
    readonly pendingSettlements: Map<string, PendingSettlement>;
    readonly nowMs: () => number;
    readonly makeLeaseId: () => string;
    readonly leaseMs: number;
  },
): Promise<AdmitTurnResult> {
  const pending = dependencies.pendingSettlements.get(input.sessionId);
  const committed = options.db.transaction(
    (tx) => {
      // Recovery runs even when this candidate is rejected; its facts still commit.
      const recoveryQueueFacts: QueueCommittedFact[] = [];
      const result = admitTurnInTransaction(tx, options, input, {
        pending,
        nowMs: dependencies.nowMs(),
        makeLeaseId: dependencies.makeLeaseId,
        leaseMs: dependencies.leaseMs,
        recoveryQueueFacts,
      });
      if (result.status !== 'accepted') return { result, facts: recoveryQueueFacts };
      const effect = options.priorityFence.acceptedInTransaction(tx, {
        sessionId: input.sessionId,
        consumeQueuePause: input.consumeQueuePause === true,
      });
      return {
        result:
          input.foreground || effect.revokeToken
            ? {
                ...result,
                ...(input.foreground ? { foreground: true as const } : {}),
                ...(effect.revokeToken ? { queuePauseRevokeToken: effect.revokeToken } : {}),
              }
            : result,
        facts: [...recoveryQueueFacts, ...effect.facts],
      };
    },
    { behavior: 'immediate' },
  );
  if (dependencies.pendingSettlements.get(input.sessionId) === pending) {
    dependencies.pendingSettlements.delete(input.sessionId);
  }
  publishQueueFacts(options, committed.facts);
  return committed.result;
}

function findPreviousTurnStartedAt(
  db: TurnRepositoryOptions['db'],
  sessionId: string,
  turnId: string,
): number | undefined {
  const current = db.get<{ sequence: number | null }>(
    sql`SELECT accepted_sequence AS sequence FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId} AND turn_id = ${turnId}`,
  );
  if (!current || current.sequence === null) return undefined;
  return db.get<{ startedAt: number }>(
    sql`SELECT accepted_at_ms AS startedAt FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId} AND accepted_sequence < ${current.sequence}
      ORDER BY accepted_sequence DESC LIMIT 1`,
  )?.startedAt;
}

async function recoverRepositoryProcessRestart(
  options: TurnRepositoryOptions,
  input: TurnProcessRestartRecoveryInput,
  legacyTurnLeaseObservations: Map<string, LegacyTurnLeaseObservation>,
): ReturnType<TurnRepository['recoverProcessRestart']> {
  if (!Number.isFinite(input.processStartedAtMs)) {
    throw new TypeError('processStartedAtMs must be finite');
  }
  const observedLegacyTurnLeases = new Set<string>();
  const committed = options.db.transaction(
    (tx) => {
      const recovery = recoverProcessRestartInTransaction(tx, {
        ...input,
        shouldRecoverLegacyTurnLease: (candidate) =>
          shouldRecoverStalledLegacyTurnLease(
            legacyTurnLeaseObservations,
            observedLegacyTurnLeases,
            candidate,
          ),
      });
      const queueFacts = recovery.liveSessionIds.flatMap((sessionId) =>
        persistedTurnConsumesQueuePause(tx, sessionId)
          ? options.priorityFence.acceptedInTransaction(tx, {
              sessionId,
              consumeQueuePause: true,
            }).facts
          : [],
      );
      return {
        result: {
          recovered: recovery.recovered,
          terminalFacts: recovery.terminalFacts,
          ...(recovery.liveSessionIds.length > 0
            ? { liveSessionIds: recovery.liveSessionIds }
            : {}),
          ...(recovery.pendingDeletionSessionIds.length > 0
            ? { pendingDeletionSessionIds: recovery.pendingDeletionSessionIds }
            : {}),
        },
        queueFacts,
      };
    },
    { behavior: 'immediate' },
  );
  for (const key of legacyTurnLeaseObservations.keys()) {
    if (!observedLegacyTurnLeases.has(key)) legacyTurnLeaseObservations.delete(key);
  }
  publishQueueFacts(options, committed.queueFacts);
  return committed.result;
}

async function releaseSessionMaintenanceLease(
  options: TurnRepositoryOptions,
  nowMs: () => number,
  lease: Parameters<TurnRepository['releaseSessionMaintenance']>[0],
): Promise<void> {
  options.db.transaction(
    (tx) => {
      const lock = findSessionLock(tx, lease.sessionId);
      if (lock?.ownerId !== lease.leaseId) return;
      if (lock.ownerKind === MAINTENANCE_DELETING_OWNER_KIND) {
        tx.run(
          sql`UPDATE local_runtime_session_locks
            SET owner_kind = ${SESSION_DELETION_OWNER_KIND},
              acquired_at_ms = ${nowMs()},
              expires_at_ms = ${DELETION_FENCE_EXPIRES_AT_MS}
            WHERE session_id = ${lease.sessionId} AND owner_id = ${lease.leaseId}`,
        );
        return;
      }
      if (lock.ownerKind === MAINTENANCE_OWNER_KIND) {
        tx.run(
          sql`DELETE FROM local_runtime_session_locks
            WHERE session_id = ${lease.sessionId} AND owner_id = ${lease.leaseId}`,
        );
      }
    },
    { behavior: 'immediate' },
  );
}

async function deleteTurnSessionData(
  options: TurnRepositoryOptions,
  pendingSettlements: Map<string, PendingSettlement>,
  sessionId: string,
): Promise<void> {
  options.db.transaction(
    (tx) => {
      const lock = findSessionLock(tx, sessionId);
      const turnIds = tx
        .all<{ turnId: string }>(
          sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress WHERE session_id = ${sessionId}`,
        )
        .map(({ turnId }) => turnId);
      if (!lock && turnIds.length === 0) return;
      if (lock?.ownerKind !== SESSION_DELETION_OWNER_KIND) {
        throw new Error(`Session deletion is not quiescent: ${sessionId}`);
      }
      tx.run(
        sql`DELETE FROM local_runtime_turn_ingress_client_requests WHERE session_id = ${sessionId}`,
      );
      if (turnIds.length > 0) {
        tx.run(
          sql`DELETE FROM local_runtime_turn_ingress_sequences WHERE ${sql.in('turn_id', turnIds)}`,
        );
      }
      tx.run(sql`DELETE FROM local_runtime_turn_ingress WHERE session_id = ${sessionId}`);
    },
    { behavior: 'immediate' },
  );
  pendingSettlements.delete(sessionId);
}

async function completeTurnSessionDeletion(
  options: TurnRepositoryOptions,
  sessionId: string,
  isLeaseOwnerCurrent: (ownerId: string) => boolean,
): Promise<void> {
  options.db.transaction(
    (tx) => {
      const lock = findSessionLock(tx, sessionId);
      if (!lock) return;
      if (lock.ownerKind !== SESSION_DELETION_OWNER_KIND) {
        throw new Error(`Session deletion is not quiescent: ${sessionId}`);
      }
      if (!isLeaseOwnerCurrent(lock.ownerId)) {
        throw new Error(`Session deletion is owned by another Runtime: ${sessionId}`);
      }
      const remainingTurn = tx.get<{ turnId: string }>(
        sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress
          WHERE session_id = ${sessionId} LIMIT 1`,
      );
      if (remainingTurn) {
        throw new Error(
          `Session deletion still has Turn data: ${sessionId}/${remainingTurn.turnId}`,
        );
      }
      tx.run(sql`DELETE FROM local_runtime_session_locks WHERE session_id = ${sessionId}`);
    },
    { behavior: 'immediate' },
  );
}

const receiptQueries = new WeakMap<
  TurnRepositoryOptions['db'],
  PreparedStatement<TurnIngressRow>
>();

function prepareReceiptQuery(db: TurnRepositoryOptions['db']): PreparedStatement<TurnIngressRow> {
  return db.prepare<TurnIngressRow>(
    `SELECT ${TURN_INGRESS_COLUMNS_SQL} FROM local_runtime_turn_ingress WHERE turn_id = ?`,
  );
}

function readTurnReceipt(
  db: TurnRepositoryOptions['db'],
  turnId: string,
): TurnIngressRow | undefined {
  let query = receiptQueries.get(db);
  if (!query) {
    query = prepareReceiptQuery(db);
    receiptQueries.set(db, query);
  }
  return query.get(turnId);
}

async function findTurnReceipt(
  options: TurnRepositoryOptions,
  turnId: string,
): ReturnType<TurnRepository['findReceipt']> {
  const receipt = readTurnReceipt(options.db, turnId);
  if (!receipt) return undefined;
  if (
    !storedBusyReason(receipt.busyReason) ||
    !receipt.inputDigest ||
    !Number.isSafeInteger(receipt.acceptedSequence) ||
    receipt.acceptedSequence === null ||
    receipt.acceptedSequence <= 0
  ) {
    throw new Error(`Turn receipt is malformed: ${turnId}`);
  }
  return {
    sessionId: receipt.sessionId,
    turnId: receipt.turnId,
    inputDigest: receipt.inputDigest,
    acceptedSequence: receipt.acceptedSequence,
  };
}

/**
 * True only for a lock positively owned by another live Runtime. Unknown or
 * dead owners stay false so recovery and the current-process admission window
 * keep their existing behavior.
 */
function isOwnedByOtherLiveRuntime(
  ownerId: string,
  liveness: {
    readonly isLeaseOwnerAlive: (ownerId: string) => boolean | undefined;
    readonly isLeaseOwnerCurrent: (ownerId: string) => boolean;
  },
): boolean {
  return !liveness.isLeaseOwnerCurrent(ownerId) && liveness.isLeaseOwnerAlive(ownerId) === true;
}

function findActiveTurn(
  db: RepositoryDb,
  sessionId: string,
  nowMs: number,
  isOwnedByOtherRuntime: (ownerId: string) => boolean,
) {
  const lock = db.get<{ ownerId: string; ownerKind: string }>(
    sql`SELECT owner_id AS ownerId, owner_kind AS ownerKind
      FROM local_runtime_session_locks
      WHERE session_id = ${sessionId}
        AND ${sql.in('owner_kind', [
          'turn',
          'compaction',
          TURN_DELETING_OWNER_KIND,
          COMPACTION_DELETING_OWNER_KIND,
        ])}
        AND expires_at_ms > ${nowMs}
      LIMIT 1`,
  );
  if (!lock) return undefined;
  const accepted = db.get<{ turnId: string; busyReason: string }>(
    sql`SELECT turn_id AS turnId, source AS busyReason
      FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId} AND status = 'accepted'
      ORDER BY accepted_sequence DESC LIMIT 1`,
  );
  const busyReason = accepted ? storedBusyReason(accepted.busyReason) : undefined;
  if (!accepted || !busyReason) return undefined;
  return {
    turnId: accepted.turnId,
    busyReason,
    ...(isOwnedByOtherRuntime(lock.ownerId) ? { ownedByOtherRuntime: true as const } : {}),
  };
}

async function findSteeringReceipt(
  options: TurnRepositoryOptions,
  input: Parameters<TurnRepository['findSteeringReceipt']>[0],
): ReturnType<TurnRepository['findSteeringReceipt']> {
  const mapping = options.db.get<{ turnId: string }>(
    sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress_client_requests
      WHERE session_id = ${input.sessionId} AND client_request_id = ${input.clientRequestId}`,
  );
  return mapping ? findTurnReceipt(options, mapping.turnId) : undefined;
}

async function reserveSteeringReceipt(
  options: TurnRepositoryOptions,
  input: Parameters<TurnRepository['reserveSteeringReceipt']>[0],
): ReturnType<TurnRepository['reserveSteeringReceipt']> {
  return options.db.transaction(
    (tx) => {
      const existing = tx.get<{ turnId: string }>(
        sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress_client_requests
          WHERE session_id = ${input.sessionId} AND client_request_id = ${input.clientRequestId}`,
      );
      if (existing) return { status: 'duplicate' as const, turnId: existing.turnId };
      const accepted = tx.get<{ turnId: string }>(
        sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress
          WHERE session_id = ${input.sessionId} AND turn_id = ${input.turnId}
            AND status = 'accepted'`,
      );
      if (!accepted) return { status: 'not-accepted' as const };
      tx.run(
        sql`INSERT INTO local_runtime_turn_ingress_client_requests
            (session_id, client_request_id, turn_id, ordinal)
          VALUES (${input.sessionId}, ${input.clientRequestId}, ${input.turnId}, 0)`,
      );
      insertReceiptAliases(tx, input);
      return { status: 'reserved' as const };
    },
    { behavior: 'immediate' },
  );
}

async function releaseSteeringReceipt(
  options: TurnRepositoryOptions,
  input: Parameters<TurnRepository['releaseSteeringReceipt']>[0],
): Promise<void> {
  options.db.transaction(
    (tx) => {
      tx.run(
        sql`DELETE FROM local_runtime_turn_ingress_client_requests
          WHERE session_id = ${input.sessionId}
            AND ${sql.in('client_request_id', [
              input.clientRequestId,
              ...(input.receiptAliases ?? []),
            ])}
            AND turn_id = ${input.turnId}`,
      );
    },
    { behavior: 'immediate' },
  );
}

async function revokeAdmission(
  options: TurnRepositoryOptions,
  input: Parameters<TurnRepository['revokeAdmission']>[0],
  restoredAtMs: number,
): Promise<boolean> {
  const committed = options.db.transaction(
    (tx) => {
      const receipt = tx.get<{ status: string }>(
        sql`SELECT status FROM local_runtime_turn_ingress
          WHERE session_id = ${input.sessionId} AND turn_id = ${input.turnId}
            AND status = 'accepted'`,
      );
      const lock = findSessionLock(tx, input.sessionId);
      if (!receipt || lock?.ownerId !== input.leaseId || lock.ownerKind !== 'turn') {
        return { revoked: false, facts: [] };
      }
      tx.run(
        sql`DELETE FROM local_runtime_turn_ingress_client_requests WHERE turn_id = ${input.turnId}`,
      );
      tx.run(sql`DELETE FROM local_runtime_turn_ingress_sequences WHERE turn_id = ${input.turnId}`);
      tx.run(sql`DELETE FROM local_runtime_turn_ingress WHERE turn_id = ${input.turnId}`);
      tx.run(
        sql`DELETE FROM local_runtime_session_locks
          WHERE session_id = ${input.sessionId} AND owner_id = ${input.leaseId}
            AND owner_kind = 'turn'`,
      );
      return {
        revoked: true,
        facts: options.priorityFence.revokedInTransaction(tx, {
          sessionId: input.sessionId,
          restoredAtMs,
          ...(input.queuePauseRevokeToken ? { revokeToken: input.queuePauseRevokeToken } : {}),
        }),
      };
    },
    { behavior: 'immediate' },
  );
  publishQueueFacts(options, committed.facts);
  return committed.revoked;
}

function storedBusyReason(value: string): AdmitTurnInput['busyReason'] | undefined {
  if (value === 'turn' || value === 'send' || value === 'dispatcher') return 'turn';
  return value === 'compaction' ? 'compaction' : undefined;
}

type Transaction = Parameters<Parameters<TurnRepositoryOptions['db']['transaction']>[0]>[0];
type SettleTurnInput = Parameters<TurnRepository['settle']>[0];
type QueueAcceptanceQuery = Parameters<TurnRepository['isAcceptedInTransaction']>[1];
type QueueLookupDb = Parameters<TurnRepository['isAcceptedInTransaction']>[0] | Transaction;
type RepositoryDb = TurnRepositoryOptions['db'] | Transaction;

function recoverAdmissionTerminalFacts(
  tx: Transaction,
  options: TurnRepositoryOptions,
  input: Pick<AdmitTurnInput, 'sessionId'>,
  context: {
    readonly pending: PendingSettlement | undefined;
    readonly nowMs: number;
    readonly recoveryQueueFacts: QueueCommittedFact[];
  },
): readonly TurnRecoveryTerminalFact[] {
  const { pending, nowMs } = context;
  const pendingRecovery = pending
    ? recoverAdmissionPendingSettlementInTransaction(tx, options.priorityFence, pending, nowMs)
    : undefined;
  if (pendingRecovery) context.recoveryQueueFacts.push(...pendingRecovery.queueFacts);
  const expiredRecovery = recoverExpiredInTransaction(tx, input.sessionId, nowMs);
  const legacyRecovery = recoverDeadLegacyOwnerInTransaction(tx, input.sessionId, nowMs);
  return [
    ...(pendingRecovery?.terminalFact ? [pendingRecovery.terminalFact] : []),
    ...expiredRecovery.terminalFacts,
    ...legacyRecovery.terminalFacts,
  ];
}

function admitTurnInTransaction(
  tx: Transaction,
  options: TurnRepositoryOptions,
  input: AdmitTurnInput,
  context: {
    readonly pending: PendingSettlement | undefined;
    readonly nowMs: number;
    readonly makeLeaseId: () => string;
    readonly leaseMs: number;
    readonly recoveryQueueFacts: QueueCommittedFact[];
  },
): AdmitTurnResult {
  const sessionRejection = options.sessionAdmission.rejectionInTransaction(tx, {
    sessionId: input.sessionId,
  });
  if (blocksAdmission(sessionRejection, input.bypassSessionMutation)) {
    return { status: 'rejected', reason: sessionRejection };
  }
  const terminalFacts = recoverAdmissionTerminalFacts(tx, options, input, context);
  const lock = findSessionLock(tx, input.sessionId);
  if (lock && isDeletionOwnerKind(lock.ownerKind)) {
    return withRecoveredTerminalFacts(
      { status: 'rejected', reason: 'session-deleting' },
      terminalFacts,
    );
  }
  const duplicate = findDuplicate(tx, input);
  if (duplicate) return withRecoveredTerminalFacts(duplicate, terminalFacts);
  const lockRejection = activeLockRejection(lock);
  if (lockRejection) return withRecoveredTerminalFacts(lockRejection, terminalFacts);
  if (
    !input.bypassPriorityFence &&
    options.priorityFence.blocksInTransaction(tx, {
      sessionId: input.sessionId,
      priority: input.priority,
    })
  ) {
    return withRecoveredTerminalFacts(
      { status: 'rejected', reason: 'priority-blocked' },
      terminalFacts,
    );
  }
  const policyRejection = options.admissionPolicy?.applyInTransaction(tx, input);
  if (policyRejection) {
    return withRecoveredTerminalFacts(
      { status: 'rejected', reason: policyRejection },
      terminalFacts,
    );
  }
  return withRecoveredTerminalFacts(
    insertAdmission(tx, input, {
      leaseId: context.makeLeaseId(),
      nowMs: context.nowMs,
      leaseMs: context.leaseMs,
    }),
    terminalFacts,
  );
}

function activeLockRejection(
  lock: ReturnType<typeof findSessionLock>,
): AdmitTurnResult | undefined {
  if (!lock) return undefined;
  return {
    status: 'rejected',
    reason: lock.ownerKind === 'compaction' ? 'compaction-active' : 'active-turn',
  };
}

function blocksAdmission(
  rejection: ReturnType<TurnRepositoryOptions['sessionAdmission']['rejectionInTransaction']>,
  bypassSessionMutation: boolean | undefined,
): rejection is NonNullable<typeof rejection> {
  return Boolean(rejection && !(rejection === 'session-mutating' && bypassSessionMutation));
}
function beginSessionDeletionInTransaction(
  tx: Transaction,
  input: {
    readonly sessionId: string;
    readonly now: number;
    readonly makeDeletionOwnerId: () => string;
    readonly isLeaseOwnerAlive: (ownerId: string) => boolean | undefined;
    readonly isLeaseOwnerCurrent: (ownerId: string) => boolean;
  },
): Exclude<Awaited<ReturnType<TurnRepository['readSessionDeletion']>>, { status: 'not-started' }> {
  const { sessionId, now, makeDeletionOwnerId, isLeaseOwnerAlive, isLeaseOwnerCurrent } = input;
  recoverExpiredDeletionTurnInTransaction(tx, sessionId, now);
  const lock = findSessionLock(tx, sessionId);
  if (!lock) {
    tx.run(
      sql`INSERT INTO local_runtime_session_locks
          (session_id, owner_id, owner_kind, acquired_at_ms, expires_at_ms)
        VALUES (${sessionId}, ${makeDeletionOwnerId()}, ${SESSION_DELETION_OWNER_KIND}, ${now}, ${DELETION_FENCE_EXPIRES_AT_MS})`,
    );
    return { status: 'quiescent' };
  }
  if (lock.ownerKind === SESSION_DELETION_OWNER_KIND) {
    if (isLeaseOwnerCurrent(lock.ownerId)) return { status: 'quiescent' };
    if (isLeaseOwnerAlive(lock.ownerId) !== false) {
      throw new Error(`Session deletion is owned by another Runtime: ${sessionId}`);
    }
    const reclaimed = tx.run(
      sql`UPDATE local_runtime_session_locks
        SET owner_id = ${makeDeletionOwnerId()},
          acquired_at_ms = ${now},
          expires_at_ms = ${DELETION_FENCE_EXPIRES_AT_MS}
        WHERE session_id = ${sessionId} AND owner_id = ${lock.ownerId}
          AND owner_kind = ${SESSION_DELETION_OWNER_KIND}`,
    );
    if (reclaimed.changes !== 1) {
      throw new Error(`Session deletion reclaim lost ownership: ${sessionId}`);
    }
    return { status: 'quiescent' };
  }
  const deletingKind = deletionPendingOwnerKind(lock.ownerKind);
  if (!deletingKind) {
    throw new Error(`Session lock cannot enter deletion: ${sessionId}/${lock.ownerKind}`);
  }
  if (lock.ownerKind !== deletingKind) {
    tx.run(
      sql`UPDATE local_runtime_session_locks SET owner_kind = ${deletingKind}
        WHERE session_id = ${sessionId} AND owner_id = ${lock.ownerId}`,
    );
  }
  if (deletingKind === MAINTENANCE_DELETING_OWNER_KIND) {
    return { status: 'maintenance' };
  }
  return { status: 'active', turnId: requireAcceptedTurnId(tx, sessionId) };
}

function recoverExpiredDeletionTurnInTransaction(
  tx: Transaction,
  sessionId: string,
  completedAtMs: number,
): void {
  const lock = findSessionLock(tx, sessionId);
  if (!lock || !deletionPendingOwnerKind(lock.ownerKind) || lock.expiresAtMs > completedAtMs) {
    return;
  }
  if (lock.ownerKind === MAINTENANCE_DELETING_OWNER_KIND) {
    tx.run(
      sql`UPDATE local_runtime_session_locks
        SET owner_kind = ${SESSION_DELETION_OWNER_KIND},
          acquired_at_ms = ${completedAtMs},
          expires_at_ms = ${DELETION_FENCE_EXPIRES_AT_MS}
        WHERE session_id = ${sessionId} AND owner_id = ${lock.ownerId}`,
    );
    return;
  }
  const turnId = requireAcceptedTurnId(tx, sessionId);
  const updated = tx.run(
    sql`UPDATE local_runtime_turn_ingress SET status = 'failed', completed_at_ms = ${completedAtMs}
      WHERE session_id = ${sessionId} AND turn_id = ${turnId} AND status = 'accepted'`,
  );
  const promoted = releaseOrPromoteDeletionFence(tx, {
    sessionId,
    leaseId: lock.ownerId,
    ownerKind: lock.ownerKind,
    completedAtMs,
  });
  if (updated.changes !== 1 || promoted.changes !== 1) {
    throw new Error(`Expired Session deletion Turn lost ownership: ${sessionId}/${turnId}`);
  }
}

function abandonSessionDeletionInTransaction(
  tx: Transaction,
  sessionId: string,
): SessionDeletionState {
  const lock = findSessionLock(tx, sessionId);
  const ownerKind = lock ? fencedOwnerKind(lock.ownerKind) : undefined;
  if (lock && ownerKind) {
    tx.run(
      sql`UPDATE local_runtime_session_locks SET owner_kind = ${ownerKind}
        WHERE session_id = ${sessionId} AND owner_id = ${lock.ownerId}`,
    );
  }
  return readSessionDeletionState(tx, sessionId);
}

function readSessionDeletionState(
  db: RepositoryDb,
  sessionId: string,
): Awaited<ReturnType<TurnRepository['readSessionDeletion']>> {
  const lock = findSessionLock(db, sessionId);
  if (!lock || !isDeletionOwnerKind(lock.ownerKind)) return { status: 'not-started' };
  if (lock.ownerKind === SESSION_DELETION_OWNER_KIND) return { status: 'quiescent' };
  if (lock.ownerKind === MAINTENANCE_DELETING_OWNER_KIND) return { status: 'maintenance' };
  return { status: 'active', turnId: requireAcceptedTurnId(db, sessionId) };
}

function findSessionLock(db: RepositoryDb, sessionId: string) {
  return db.get<SessionLockRow>(
    sql`SELECT ${SESSION_LOCK_COLUMNS} FROM local_runtime_session_locks WHERE session_id = ${sessionId}`,
  );
}

function requireAcceptedTurnId(db: RepositoryDb, sessionId: string): string {
  const accepted = db.get<{ turnId: string }>(
    sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId} AND status = 'accepted'
      ORDER BY accepted_sequence DESC LIMIT 1`,
  );
  if (!accepted) throw new Error(`Session deletion active Turn is missing: ${sessionId}`);
  return accepted.turnId;
}

function deletionPendingOwnerKind(ownerKind: string): string | undefined {
  if (ownerKind === 'turn' || ownerKind === TURN_DELETING_OWNER_KIND) {
    return TURN_DELETING_OWNER_KIND;
  }
  if (ownerKind === 'compaction' || ownerKind === COMPACTION_DELETING_OWNER_KIND) {
    return COMPACTION_DELETING_OWNER_KIND;
  }
  if (ownerKind === MAINTENANCE_OWNER_KIND || ownerKind === MAINTENANCE_DELETING_OWNER_KIND) {
    return MAINTENANCE_DELETING_OWNER_KIND;
  }
  return undefined;
}

function fencedOwnerKind(ownerKind: string): string | undefined {
  if (ownerKind === TURN_DELETING_OWNER_KIND) return 'turn';
  if (ownerKind === COMPACTION_DELETING_OWNER_KIND) return 'compaction';
  if (ownerKind === MAINTENANCE_DELETING_OWNER_KIND) return MAINTENANCE_OWNER_KIND;
  return undefined;
}

function findAcceptedQueueTurn(db: QueueLookupDb, query: QueueAcceptanceQuery) {
  const receipt = db.get<TurnIngressRow>(
    sql`SELECT ${TURN_INGRESS_COLUMNS} FROM local_runtime_turn_ingress
      WHERE session_id = ${query.sessionId} AND claim_id = ${query.claimId}`,
  );
  if (
    receipt &&
    receipt.claimSource === query.source &&
    (!query.turnId || receipt.turnId === query.turnId) &&
    sameStrings(parseStringArray(receipt.queueItemIdsJson), query.queueItemIds)
  ) {
    return receipt;
  }
  return undefined;
}

function parseStringArray(value: string | null): readonly string[] {
  try {
    const parsed = value ? (JSON.parse(value) as unknown) : [];
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')
      ? parsed
      : [];
  } catch {
    return [];
  }
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function withRecoveredTerminalFacts<T extends object>(
  result: T,
  terminalFacts: readonly TurnRecoveryTerminalFact[],
): T & { readonly recoveredTerminalFacts?: readonly TurnRecoveryTerminalFact[] } {
  return terminalFacts.length > 0 ? { ...result, recoveredTerminalFacts: terminalFacts } : result;
}

function settleInTransaction(tx: Transaction, input: SettleTurnInput, completedAtMs: number) {
  const lock = tx.get<{ ownerId: string; ownerKind: string }>(
    sql`SELECT owner_id AS ownerId, owner_kind AS ownerKind
      FROM local_runtime_session_locks WHERE session_id = ${input.sessionId}`,
  );
  const accepted = tx.get<{ turnId: string }>(
    sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress
      WHERE session_id = ${input.sessionId} AND status = 'accepted'
      ORDER BY accepted_sequence DESC LIMIT 1`,
  );
  if (!lock || lock.ownerId !== input.leaseId || accepted?.turnId !== input.turnId) {
    return { status: 'stale-owner' as const };
  }
  const updated = tx.run(
    sql`UPDATE local_runtime_turn_ingress SET status = ${input.outcome}, completed_at_ms = ${completedAtMs}
      WHERE turn_id = ${input.turnId} AND session_id = ${input.sessionId} AND status = 'accepted'`,
  );
  const released = releaseOrPromoteDeletionFence(tx, {
    sessionId: input.sessionId,
    leaseId: input.leaseId,
    ownerKind: lock.ownerKind,
    completedAtMs,
  });
  if (updated.changes !== 1 || released.changes !== 1) {
    throw new Error(`Turn settlement lost ownership: ${input.sessionId}/${input.turnId}`);
  }
  return { status: 'settled' as const, completedAtMs, outcome: input.outcome };
}

function findDuplicate(tx: Transaction, input: AdmitTurnInput): AdmitTurnResult | undefined {
  const byTurn = tx.get<TurnIngressRow>(
    sql`SELECT ${TURN_INGRESS_COLUMNS} FROM local_runtime_turn_ingress
      WHERE turn_id = ${input.turnId}`,
  );
  if (byTurn) return classifyDuplicate(byTurn, input);
  const byClientRequest = input.clientRequestId
    ? tx.get<TurnIngressRow>(
        sql`SELECT ${TURN_INGRESS_COLUMNS} FROM local_runtime_turn_ingress
          WHERE session_id = ${input.sessionId} AND client_request_id = ${input.clientRequestId}`,
      )
    : undefined;
  if (byClientRequest) return classifyDuplicate(byClientRequest, input);
  const claimId = input.queueIngress?.claimId;
  const byClaim = claimId
    ? tx.get<TurnIngressRow>(
        sql`SELECT ${TURN_INGRESS_COLUMNS} FROM local_runtime_turn_ingress
          WHERE claim_id = ${claimId}`,
      )
    : undefined;
  return byClaim ? classifyDuplicate(byClaim, input) : undefined;
}

function classifyDuplicate(receipt: TurnIngressRow, input: AdmitTurnInput): AdmitTurnResult {
  const exact =
    receipt.sessionId === input.sessionId &&
    storedBusyReason(receipt.busyReason) === input.busyReason &&
    receipt.inputDigest === input.inputDigest &&
    receipt.claimId === (input.queueIngress?.claimId ?? null) &&
    receipt.claimSource === (input.queueIngress?.provenance.source ?? null) &&
    sameStrings(
      parseStringArray(receipt.queueItemIdsJson),
      input.queueIngress ? [input.queueIngress.itemId] : [],
    );
  return exact
    ? { status: 'duplicate', turnId: receipt.turnId }
    : { status: 'rejected', reason: 'ingress-conflict' };
}

function insertAdmission(
  tx: Transaction,
  input: AdmitTurnInput,
  lease: { readonly leaseId: string; readonly nowMs: number; readonly leaseMs: number },
): AdmitTurnResult {
  const { leaseId, nowMs, leaseMs } = lease;
  tx.run(
    sql`INSERT INTO local_runtime_session_locks
        (session_id, owner_id, owner_kind, acquired_at_ms, expires_at_ms)
      VALUES (${input.sessionId}, ${leaseId}, ${input.busyReason}, ${nowMs}, ${nowMs + leaseMs})`,
  );
  const sequence = tx.get<{ value: number }>(
    sql`INSERT INTO local_runtime_turn_ingress_sequences (turn_id)
      VALUES (${input.turnId})
      RETURNING sequence AS value`,
  )!.value;
  tx.run(
    sql`INSERT INTO local_runtime_turn_ingress (
        turn_id, session_id, source, client_request_id, claim_id, claim_source,
        queue_item_ids_json, input_json, status, accepted_at_ms, accepted_sequence,
        input_digest, input_metadata_json
      ) VALUES (
        ${input.turnId},
        ${input.sessionId},
        ${input.busyReason},
        ${input.clientRequestId ? input.clientRequestId : null},
        ${input.queueIngress ? input.queueIngress.claimId : null},
        ${input.queueIngress ? input.queueIngress.provenance.source : null},
        ${input.queueIngress ? JSON.stringify([input.queueIngress.itemId]) : null},
        '{}',
        'accepted',
        ${nowMs},
        ${sequence},
        ${input.inputDigest},
        ${JSON.stringify({
          ...input.inputMetadata,
          ...(input.foreground ? { foreground: true } : {}),
          ...(input.consumeQueuePause ? { consumeQueuePause: true } : {}),
        })}
      )`,
  );
  if (input.clientRequestId) {
    tx.run(
      sql`INSERT INTO local_runtime_turn_ingress_client_requests
          (session_id, client_request_id, turn_id, ordinal)
        VALUES (${input.sessionId}, ${input.clientRequestId}, ${input.turnId}, 0)`,
    );
    insertReceiptAliases(tx, input);
  }
  return { status: 'accepted', leaseId, acceptedSequence: sequence, acceptedAtMs: nowMs };
}
