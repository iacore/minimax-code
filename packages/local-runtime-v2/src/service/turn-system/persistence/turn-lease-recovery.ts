import {
  SESSION_DELETION_OWNER_KIND,
  MAINTENANCE_DELETING_OWNER_KIND,
  TURN_DELETING_OWNER_KIND,
  COMPACTION_DELETING_OWNER_KIND,
} from '../../../infra/db/schema/turn.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import type {
  ProcessRestartOwnerKind,
  ProcessRestartRecoveryEntry,
  TurnRecoveryTerminalFact,
  TurnRepositoryOptions,
} from './contracts.js';

interface SessionLockRow {
  readonly sessionId: string;
  readonly ownerId: string;
  readonly ownerKind: string;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
}

const SESSION_LOCK_COLUMNS = sql.literal(
  'session_id AS sessionId, owner_id AS ownerId, owner_kind AS ownerKind, acquired_at_ms AS acquiredAtMs, expires_at_ms AS expiresAtMs',
);

const LEGACY_TURN_LEASE_STALL_MS = 30_000;
const LEGACY_TURN_LEASE_OWNER_ID =
  /^turn-lease:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface LegacyTurnLeaseObservation {
  readonly expiresAtMs: number;
  readonly unchangedSinceMs: number;
}

interface LegacyTurnLeaseCandidate {
  readonly sessionId: string;
  readonly ownerId: string;
  readonly ownerKind: string;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
  readonly observedAtMs: number;
}

export function shouldRecoverStalledLegacyTurnLease(
  observations: Map<string, LegacyTurnLeaseObservation>,
  observedLeases: Set<string>,
  candidate: LegacyTurnLeaseCandidate,
): boolean {
  if (!LEGACY_TURN_LEASE_OWNER_ID.test(candidate.ownerId)) return false;
  const key = [
    candidate.sessionId,
    candidate.ownerId,
    candidate.ownerKind,
    String(candidate.acquiredAtMs),
  ].join('\u0000');
  observedLeases.add(key);
  const previous = observations.get(key);
  if (
    !previous ||
    previous.expiresAtMs !== candidate.expiresAtMs ||
    candidate.observedAtMs < previous.unchangedSinceMs
  ) {
    observations.set(key, {
      expiresAtMs: candidate.expiresAtMs,
      unchangedSinceMs: candidate.observedAtMs,
    });
    return false;
  }
  if (candidate.observedAtMs - previous.unchangedSinceMs < LEGACY_TURN_LEASE_STALL_MS) {
    return false;
  }
  observations.delete(key);
  return true;
}

export const MAINTENANCE_OWNER_KIND = 'maintenance';
export const DELETION_FENCE_EXPIRES_AT_MS = Number.MAX_SAFE_INTEGER;

const PROCESS_RESTART_OWNER_KINDS: readonly ProcessRestartOwnerKind[] = [
  'turn',
  'compaction',
  'send',
  'dispatcher',
  MAINTENANCE_OWNER_KIND,
  TURN_DELETING_OWNER_KIND,
  COMPACTION_DELETING_OWNER_KIND,
  MAINTENANCE_DELETING_OWNER_KIND,
  SESSION_DELETION_OWNER_KIND,
];

type TurnLeaseRecoveryTransaction = Parameters<
  Parameters<TurnRepositoryOptions['db']['transaction']>[0]
>[0];

interface TurnLeaseRecoveryResult {
  readonly released: boolean;
  readonly terminalFacts: readonly TurnRecoveryTerminalFact[];
}

export interface TurnProcessRestartRecoveryInput {
  readonly processStartedAtMs: number;
  readonly sessionIds?: readonly string[];
  readonly completedAtMs: number;
  readonly isLeaseOwnerAlive: (ownerId: string) => boolean | undefined;
  readonly makeDeletionOwnerId: () => string;
  readonly shouldRecoverLegacyTurnLease?: (input: {
    readonly sessionId: string;
    readonly ownerId: string;
    readonly ownerKind: string;
    readonly acquiredAtMs: number;
    readonly expiresAtMs: number;
    readonly observedAtMs: number;
  }) => boolean;
}

interface TurnProcessRestartRecoveryResult {
  readonly recovered: ProcessRestartRecoveryEntry[];
  readonly liveSessionIds: string[];
  readonly pendingDeletionSessionIds: string[];
  readonly terminalFacts: readonly TurnRecoveryTerminalFact[];
}

export function recoverExpiredInTransaction(
  tx: TurnLeaseRecoveryTransaction,
  sessionId: string,
  nowMs: number,
): TurnLeaseRecoveryResult {
  const expired = tx.get<SessionLockRow>(
    sql`SELECT ${SESSION_LOCK_COLUMNS} FROM local_runtime_session_locks
      WHERE session_id = ${sessionId} AND expires_at_ms <= ${nowMs}`,
  );
  if (!expired) return { released: false, terminalFacts: [] };
  return releaseRecoveredLockInTransaction(tx, expired, nowMs, 'expired-lease');
}

export function recoverDeadLegacyOwnerInTransaction(
  tx: TurnLeaseRecoveryTransaction,
  sessionId: string,
  nowMs: number,
): TurnLeaseRecoveryResult {
  const lock = findSessionLock(tx, sessionId);
  if (!lock || legacyProcessOwnerAlive(lock) !== false) {
    return { released: false, terminalFacts: [] };
  }
  return releaseRecoveredLockInTransaction(tx, lock, nowMs, 'process-restart');
}

export function recoverProcessRestartInTransaction(
  tx: TurnLeaseRecoveryTransaction,
  input: TurnProcessRestartRecoveryInput,
): TurnProcessRestartRecoveryResult {
  const { completedAtMs, isLeaseOwnerAlive, makeDeletionOwnerId, shouldRecoverLegacyTurnLease } =
    input;
  const orphanedLocks = findRecoverableLocks(tx, input);
  const recovered: ProcessRestartRecoveryEntry[] = [];
  const liveSessionIds: string[] = [];
  const pendingDeletionSessionIds: string[] = [];
  for (const lock of orphanedLocks) {
    const ownerAlive = isLeaseOwnerAlive(lock.ownerId);
    const recoverStalledLegacyLease =
      ownerAlive === undefined &&
      lock.expiresAtMs > completedAtMs &&
      shouldRecoverLegacyTurnLease?.({
        sessionId: lock.sessionId,
        ownerId: lock.ownerId,
        ownerKind: lock.ownerKind,
        acquiredAtMs: lock.acquiredAtMs,
        expiresAtMs: lock.expiresAtMs,
        observedAtMs: completedAtMs,
      }) === true;
    if (
      ownerAlive === true ||
      (ownerAlive === undefined && lock.expiresAtMs > completedAtMs && !recoverStalledLegacyLease)
    ) {
      liveSessionIds.push(lock.sessionId);
      continue;
    }
    if (lock.ownerKind === SESSION_DELETION_OWNER_KIND) {
      const reclaimed = tx.run(
        sql`UPDATE local_runtime_session_locks
          SET owner_id = ${makeDeletionOwnerId()},
            acquired_at_ms = ${completedAtMs},
            expires_at_ms = ${DELETION_FENCE_EXPIRES_AT_MS}
          WHERE session_id = ${lock.sessionId} AND owner_id = ${lock.ownerId}
            AND owner_kind = ${lock.ownerKind} AND acquired_at_ms = ${lock.acquiredAtMs}`,
      );
      if (reclaimed.changes !== 1) {
        throw new Error(`Session deletion recovery lost ownership: ${lock.sessionId}`);
      }
      pendingDeletionSessionIds.push(lock.sessionId);
      continue;
    }
    recovered.push(recoverProcessRestartLockInTransaction(tx, lock, completedAtMs));
  }
  return {
    recovered,
    liveSessionIds,
    pendingDeletionSessionIds,
    terminalFacts: recovered.flatMap((entry) =>
      entry.turnId
        ? [
            createRecoveredTerminalFact(
              entry.sessionId,
              entry.turnId,
              completedAtMs,
              'process-restart',
            ),
          ]
        : [],
    ),
  };
}

function findRecoverableLocks(
  tx: TurnLeaseRecoveryTransaction,
  input: Pick<TurnProcessRestartRecoveryInput, 'processStartedAtMs' | 'sessionIds'>,
): SessionLockRow[] {
  const baseConditions: SqlFragment[] = [
    sql.in('owner_kind', [...PROCESS_RESTART_OWNER_KINDS]),
    sql`acquired_at_ms < ${input.processStartedAtMs}`,
  ];
  if (!input.sessionIds) {
    return tx.all<SessionLockRow>(
      sql`SELECT ${SESSION_LOCK_COLUMNS} FROM local_runtime_session_locks
        WHERE ${sql.and(baseConditions)}
        ORDER BY session_id ASC`,
    );
  }
  const sessionIdGroups = groupedSessionIds(input.sessionIds);
  return sessionIdGroups
    .flatMap((sessionIdGroup) =>
      tx.all<SessionLockRow>(
        sql`SELECT ${SESSION_LOCK_COLUMNS} FROM local_runtime_session_locks
          WHERE ${sql.and([
            ...baseConditions,
            ...(sessionIdGroup ? [sql.in('session_id', [...sessionIdGroup])] : []),
          ])}
          ORDER BY session_id ASC`,
      ),
    )
    .sort(compareSessionIds);
}

function groupedSessionIds(
  sessionIds: readonly string[] | undefined,
): readonly (readonly string[] | undefined)[] {
  if (!sessionIds) return [undefined];
  const uniqueSessionIds = [...new Set(sessionIds)].sort(compareSessionId);
  if (uniqueSessionIds.length === 0) return [];
  const groups: string[][] = [];
  for (let start = 0; start < uniqueSessionIds.length; start += 500) {
    groups.push(uniqueSessionIds.slice(start, start + 500));
  }
  return groups;
}

function compareSessionIds(left: SessionLockRow, right: SessionLockRow): number {
  return compareSessionId(left.sessionId, right.sessionId);
}

function compareSessionId(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function createRecoveredTerminalFact(
  sessionId: string,
  turnId: string,
  completedAtMs: number,
  reason: TurnRecoveryTerminalFact['reason'],
): TurnRecoveryTerminalFact {
  return {
    sessionId,
    turnId,
    completedAtMs,
    outcome: 'failed',
    reason,
  };
}

function releaseRecoveredLockInTransaction(
  tx: TurnLeaseRecoveryTransaction,
  lock: SessionLockRow,
  completedAtMs: number,
  reason: TurnRecoveryTerminalFact['reason'],
): TurnLeaseRecoveryResult & { readonly released: true } {
  const orphan = tx.get<{ turnId: string }>(
    sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress
      WHERE session_id = ${lock.sessionId} AND status = 'accepted'
      ORDER BY accepted_sequence DESC LIMIT 1`,
  );
  const terminalFacts: readonly TurnRecoveryTerminalFact[] = orphan
    ? [createRecoveredTerminalFact(lock.sessionId, orphan.turnId, completedAtMs, reason)]
    : [];
  if (orphan) {
    tx.run(
      sql`UPDATE local_runtime_turn_ingress SET status = 'failed', completed_at_ms = ${completedAtMs}
        WHERE turn_id = ${orphan.turnId}`,
    );
  }
  tx.run(
    sql`DELETE FROM local_runtime_session_locks
      WHERE session_id = ${lock.sessionId} AND owner_id = ${lock.ownerId}
        AND owner_kind = ${lock.ownerKind}`,
  );
  return { released: true, terminalFacts };
}

function legacyProcessOwnerAlive(lock: SessionLockRow): boolean | undefined {
  const match = /^(electron|cli|runtime):([1-9]\d*):.+$/.exec(lock.ownerId);
  if (!match || match[1] !== lock.ownerKind) return undefined;
  const pid = Number(match[2]);
  if (!Number.isSafeInteger(pid)) return undefined;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) return undefined;
    if (error.code === 'EPERM') return true;
    return error.code === 'ESRCH' ? false : undefined;
  }
}

function findSessionLock(tx: TurnLeaseRecoveryTransaction, sessionId: string) {
  return tx.get<SessionLockRow>(
    sql`SELECT ${SESSION_LOCK_COLUMNS} FROM local_runtime_session_locks WHERE session_id = ${sessionId}`,
  );
}

function recoverProcessRestartLockInTransaction(
  tx: TurnLeaseRecoveryTransaction,
  lock: SessionLockRow,
  completedAtMs: number,
): ProcessRestartRecoveryEntry {
  const ownerKind = lock.ownerKind as ProcessRestartOwnerKind;
  const turnId = isTurnOwnerKind(ownerKind)
    ? failLatestAcceptedTurnInTransaction(tx, lock.sessionId, completedAtMs)
    : undefined;
  const released = tx.run(
    sql`DELETE FROM local_runtime_session_locks
      WHERE session_id = ${lock.sessionId} AND owner_id = ${lock.ownerId}
        AND owner_kind = ${lock.ownerKind} AND acquired_at_ms = ${lock.acquiredAtMs}`,
  );
  if (released.changes !== 1) {
    throw new Error(`Process restart recovery lost ownership: ${lock.sessionId}/${lock.ownerId}`);
  }
  return restartRecoveryEntry(lock.sessionId, ownerKind, turnId);
}

function failLatestAcceptedTurnInTransaction(
  tx: TurnLeaseRecoveryTransaction,
  sessionId: string,
  completedAtMs: number,
): string | undefined {
  const orphan = tx.get<{ turnId: string }>(
    sql`SELECT turn_id AS turnId FROM local_runtime_turn_ingress
      WHERE session_id = ${sessionId} AND status = 'accepted'
      ORDER BY accepted_sequence DESC LIMIT 1`,
  );
  if (!orphan) return undefined;
  const updated = tx.run(
    sql`UPDATE local_runtime_turn_ingress SET status = 'failed', completed_at_ms = ${completedAtMs}
      WHERE turn_id = ${orphan.turnId} AND status = 'accepted'`,
  );
  if (updated.changes !== 1) {
    throw new Error(`Process restart Turn recovery lost ownership: ${sessionId}/${orphan.turnId}`);
  }
  return orphan.turnId;
}

function restartRecoveryEntry(
  sessionId: string,
  ownerKind: ProcessRestartOwnerKind,
  turnId?: string,
): ProcessRestartRecoveryEntry {
  return {
    sessionId,
    ownerKind,
    ...(turnId ? { turnId } : {}),
    disposition: 'released',
  };
}

function isTurnOwnerKind(ownerKind: ProcessRestartOwnerKind): boolean {
  return (
    ownerKind === 'turn' ||
    ownerKind === 'compaction' ||
    ownerKind === 'send' ||
    ownerKind === 'dispatcher' ||
    isDeletingTurnOwnerKind(ownerKind)
  );
}

function isDeletingTurnOwnerKind(ownerKind: ProcessRestartOwnerKind): boolean {
  return ownerKind === TURN_DELETING_OWNER_KIND || ownerKind === COMPACTION_DELETING_OWNER_KIND;
}

export {
  SESSION_DELETION_OWNER_KIND,
  MAINTENANCE_DELETING_OWNER_KIND,
  TURN_DELETING_OWNER_KIND,
  COMPACTION_DELETING_OWNER_KIND,
} from '../../../infra/db/schema/turn.js';
