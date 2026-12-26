export type AskUserReminderPolicy = 'auto' | 'block' | 'skip' | 'goal-skip';

export declare function buildAskUserPolicyBlock(policy: AskUserReminderPolicy): string;
export declare function buildAskUserGuidanceBlock(): string;
export declare function findLatestAskUserPolicyDeclaration(
  texts: readonly string[],
): AskUserReminderPolicy | undefined;
export declare function hasAskUserGuidance(texts: readonly string[]): boolean;

export type AskUserPolicyReminderReason =
  | 'no-ask-user-tool'
  | 'already-declared'
  | 'auto-without-declaration'
  | 'first-declaration'
  | 'policy-changed'
  | 'restore-auto';

export type AskUserGuidanceReminderReason =
  | 'no-ask-user-tool'
  | 'unmanaged-provider'
  | 'already-in-history'
  | 'missing-from-history';

export interface AskUserReminderDecision {
  /** Complete `<system-reminder>` block, or undefined when nothing is injected. */
  readonly reminder?: string;
  readonly policy: {
    readonly injected: boolean;
    readonly reason: AskUserPolicyReminderReason;
    readonly effective: AskUserReminderPolicy;
    readonly declared?: AskUserReminderPolicy;
  };
  readonly guidance: {
    readonly injected: boolean;
    readonly reason: AskUserGuidanceReminderReason;
  };
}

export declare function decideAskUserReminders(input: {
  readonly effectivePolicy: AskUserReminderPolicy;
  readonly hasAskUserTool: boolean;
  readonly managedProvider: boolean;
  /** Runtime-owned text of earlier user messages, oldest first. */
  readonly historyTexts: readonly string[];
}): AskUserReminderDecision;
