import type { ThreadGoalState } from './types.js';

export declare const THREAD_GOAL_USAGE_RECOVERY_MAX_HORIZON_MS: number;
export declare const THREAD_GOAL_AUTO_RECOVERABLE_USAGE_REASON: 'usage_limited(provider_quota)';
export declare function normalizeUsageRecoveryAtMs(
  candidate: number | null | undefined,
  nowMs: number,
): number | undefined;
export declare function isAwaitingUsageRecovery(
  goal: Pick<ThreadGoalState, 'status' | 'statusReason' | 'usageRecoveryAtMs'>,
): goal is Pick<ThreadGoalState, 'status' | 'statusReason'> & { usageRecoveryAtMs: number };
export declare function usageRecoveryDelayMs(
  goal: Pick<ThreadGoalState, 'status' | 'statusReason' | 'usageRecoveryAtMs'>,
  nowMs: number,
): number | undefined;
