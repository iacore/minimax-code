import type { ThreadGoalState } from './types.js';

export declare const DEFAULT_GOAL_CONTINUATION_TEMPLATE: string;
export declare const DEFAULT_GOAL_RECOVERY_TEMPLATE: string;
export declare const DEFAULT_GOAL_RECOVERY_TERMINAL_AUDIT_TEMPLATE: string;
export declare const DEFAULT_GOAL_TERMINAL_AUDIT_TEMPLATE: string;

export declare function renderKickoffPrompt(
  goal: Pick<ThreadGoalState, 'objective'>,
  template?: string,
): string;
export declare function renderContinuationPrompt(
  goal: Pick<ThreadGoalState, 'objective' | 'lastVerification'>,
  template?: string,
): string;
export declare function renderNudgePrompt(
  goal: Pick<ThreadGoalState, 'objective' | 'lastVerification'> &
    Partial<Pick<ThreadGoalState, 'noProgressStreak' | 'noToolStreak'>>,
  template?: string,
): string;
export declare function renderRecoveryPrompt(
  goal: Pick<ThreadGoalState, 'objective' | 'lastVerification'>,
  continuationTemplate?: string,
  recoveryTemplate?: string,
): string;
export declare function renderTerminalAuditPrompt(
  goal: Pick<ThreadGoalState, 'objective' | 'lastVerification'>,
  continuationTemplate?: string,
  auditTemplate?: string,
): string;
export declare function renderRecoveryTerminalAuditPrompt(
  goal: Pick<ThreadGoalState, 'objective' | 'lastVerification'>,
  continuationTemplate?: string,
  combinedTemplate?: string,
): string;
