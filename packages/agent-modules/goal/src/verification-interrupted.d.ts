import type { ThreadGoalStatusReason } from './types.js';

export type ThreadGoalVerificationInterruptedReason = Extract<
  ThreadGoalStatusReason,
  `paused(verifier_${string})` | 'paused(route_unavailable)'
>;
export declare function isVerificationInterruptedReason(
  reason: ThreadGoalStatusReason | null | undefined,
): reason is ThreadGoalVerificationInterruptedReason;
export declare function renderVerificationInterruptedNotice(
  reason: ThreadGoalVerificationInterruptedReason,
): string;
