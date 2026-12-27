import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import type { TurnAdmissionPriority, TurnAdmissionPriorityFence } from '../contracts.js';
import type { QueueCommittedFactSink } from './committed-service.js';
import type { QueuePause } from './repo/contract.js';

/**
 * Gives already-enqueued work priority without leaking Queue persistence into
 * TurnSystem. Exact Queue claims and explicit retry continuations bypass the
 * durable Pause; ordinary candidates are fenced by Queue order.
 */
export function createQueueTurnAdmissionPriorityFence(
  options: {
    readonly facts?: QueueCommittedFactSink;
  } = {},
): TurnAdmissionPriorityFence {
  return {
    blocksInTransaction: blocksQueueCandidate,
    acceptedInTransaction: (db, input) => {
      if (!input.consumeQueuePause) return { facts: [] };
      const row = db.get<{ cause: string; triggerTurnId: string; pausedAtMs: number }>(
        sql`SELECT cause AS cause, trigger_turn_id AS triggerTurnId, paused_at_ms AS pausedAtMs
          FROM local_runtime_queue_pauses WHERE session_id = ${input.sessionId} LIMIT 1`,
      );
      if (!row) return { facts: [] };
      db.run(sql`DELETE FROM local_runtime_queue_pauses WHERE session_id = ${input.sessionId}`);
      const revokeToken: QueuePause = {
        cause: row.cause as QueuePause['cause'],
        triggerTurnId: row.triggerTurnId,
        pausedAtMs: row.pausedAtMs,
      };
      return {
        revokeToken,
        facts: [
          {
            kind: 'execution-state-changed',
            sessionId: input.sessionId,
            paused: false,
          },
        ],
      };
    },
    settledInTransaction: (db, input) => {
      if (!input.cause) return [];
      const pendingCount = Number(
        db.get<{ total: number }>(sql`
          SELECT count(*) AS total
          FROM local_runtime_queue_items
          WHERE session_id = ${input.sessionId}
            AND status IN ('queued', 'claimed')
            AND (
              status = 'claimed'
              OR expires_at_ms IS NULL
              OR expires_at_ms > ${input.pausedAtMs}
            )
        `)?.total ?? 0,
      );
      if (pendingCount === 0) return [];
      const recorded =
        db.run(sql`
          INSERT INTO local_runtime_queue_pauses (session_id, cause, trigger_turn_id, paused_at_ms)
          VALUES (${input.sessionId}, ${input.cause}, ${input.triggerTurnId}, ${input.pausedAtMs})
          ON CONFLICT (session_id) DO UPDATE SET
            cause = excluded.cause,
            trigger_turn_id = excluded.trigger_turn_id,
            paused_at_ms = excluded.paused_at_ms
        `).changes === 1;
      return recorded
        ? [
            {
              kind: 'execution-state-changed',
              sessionId: input.sessionId,
              paused: true,
            },
          ]
        : [];
    },
    revokedInTransaction: (db, input) => {
      if (!input.revokeToken) return [];
      const pending = Boolean(
        db.get<{ id: number }>(sql`
          SELECT id FROM local_runtime_queue_items
          WHERE session_id = ${input.sessionId}
            AND status IN ('queued', 'claimed')
            AND (
              status = 'claimed'
              OR expires_at_ms IS NULL
              OR expires_at_ms > ${input.restoredAtMs}
            )
          LIMIT 1
        `),
      );
      if (!pending) return [];
      const inserted =
        db.run(sql`
          INSERT INTO local_runtime_queue_pauses (session_id, cause, trigger_turn_id, paused_at_ms)
          VALUES (
            ${input.sessionId},
            ${input.revokeToken.cause},
            ${input.revokeToken.triggerTurnId},
            ${input.revokeToken.pausedAtMs}
          )
          ON CONFLICT (session_id) DO NOTHING
        `).changes === 1;
      return inserted
        ? [
            {
              kind: 'execution-state-changed',
              sessionId: input.sessionId,
              paused: true,
            },
          ]
        : [];
    },
    publishCommitted: (facts) => options.facts?.handle(facts),
  };
}

function blocksQueueCandidate(
  db: AppDb,
  input: {
    readonly sessionId: string;
    readonly priority: TurnAdmissionPriority;
  },
): boolean {
  const paused = Boolean(
    db.get<{ sessionId: string }>(sql`
      SELECT session_id AS sessionId FROM local_runtime_queue_pauses
      WHERE session_id = ${input.sessionId} LIMIT 1
    `),
  );
  if (paused && !bypassesQueuePause(input.priority)) return true;
  if (bypassesQueueOrder(input.priority)) return false;
  const queueClaimId = 'queueClaimId' in input.priority ? input.priority.queueClaimId : undefined;
  if (queueClaimId) {
    return claimedQueueItemBlocks(db, input.sessionId, input.priority, queueClaimId);
  }
  if (input.priority.kind === 'selected-queue-item') return true;
  if (input.priority.kind === 'continued-queue-head') return true;
  return Boolean(
    db.get<{ id: number }>(sql`
      SELECT id FROM local_runtime_queue_items
      WHERE session_id = ${input.sessionId}
        AND status IN ('queued', 'claimed')
        AND created_at_ms <= ${input.priority.candidateCreatedAtMs}
      ORDER BY id ASC
      LIMIT 1
    `),
  );
}

function claimedQueueItemBlocks(
  db: AppDb,
  sessionId: string,
  priority: Extract<
    TurnAdmissionPriority,
    { readonly kind: 'fifo' | 'continued-queue-head' | 'selected-queue-item' }
  >,
  queueClaimId: string,
): boolean {
  const firstClaimedId = db.get<{ id: number | null }>(sql`
    SELECT min(id) AS id FROM local_runtime_queue_items
    WHERE session_id = ${sessionId} AND claim_id = ${queueClaimId} AND status = 'claimed'
  `)?.id;
  if (firstClaimedId === null || firstClaimedId === undefined) return true;
  if (priority.kind === 'selected-queue-item') return false;
  // Rows that yielded their position for this very claim are not blockers.
  // They keep their queue position and identity; only this admission ignores
  // them, and only because the selection policy already approved the yield.
  const yieldedItemIds =
    'yieldedQueueItemIds' in priority ? (priority.yieldedQueueItemIds ?? []) : [];
  const conditions: SqlFragment[] = [
    sql`session_id = ${sessionId}`,
    sql`status IN ('queued', 'claimed')`,
    sql`id < ${firstClaimedId}`,
  ];
  if (yieldedItemIds.length > 0) {
    conditions.push(sql`item_id NOT IN ${sql.in([...yieldedItemIds])}`);
  }
  return Boolean(
    db.get<{ id: number }>(sql`
      SELECT id FROM local_runtime_queue_items
      WHERE ${sql.and(conditions)}
      ORDER BY id ASC
      LIMIT 1
    `),
  );
}

function bypassesQueuePause(priority: TurnAdmissionPriority): boolean {
  return (
    priority.kind === 'continued-queue-head' ||
    priority.kind === 'selected-queue-item' ||
    priority.kind === 'retry-continuation' ||
    priority.kind === 'turn-continuation' ||
    priority.kind === 'paused-queue-send' ||
    priority.kind === 'user-input-resume'
  );
}

function bypassesQueueOrder(priority: TurnAdmissionPriority): priority is Extract<
  TurnAdmissionPriority,
  {
    readonly kind:
      | 'retry-continuation'
      | 'turn-continuation'
      | 'paused-queue-send'
      | 'user-input-resume';
  }
> {
  return (
    priority.kind === 'retry-continuation' ||
    priority.kind === 'turn-continuation' ||
    priority.kind === 'paused-queue-send' ||
    priority.kind === 'user-input-resume'
  );
}
