export interface ManagedSkillReceiptStore {
  hasLoaded(sessionId: string, skill: string): boolean;
  markLoaded(sessionId: string, skill: string): void;
  loadedSkills(sessionId: string): readonly string[];
  clearSkill(sessionId: string, skill: string): boolean;
  clearSession(sessionId: string): number;
  clear(): void;
  markPreloadFailed(sessionId: string, skill: string): void;
  hasPreloadFailed(sessionId: string, skill: string): boolean;
  recordPreloadReceipts(sessionId: string, turnId: string, skills: readonly string[]): void;
  settlePreloadReceipts(sessionId: string, turnId: string, committed: boolean): number;
  claimHistoryRestore(sessionId: string): boolean;
}
export declare class ManagedSkillReceipts implements ManagedSkillReceiptStore {
  claimHistoryRestore(sessionId: string): boolean;
  hasLoaded(sessionId: string, skill: string): boolean;
  markLoaded(sessionId: string, skill: string): void;
  loadedSkills(sessionId: string): readonly string[];
  clearSkill(sessionId: string, skill: string): boolean;
  markPreloadFailed(sessionId: string, skill: string): void;
  hasPreloadFailed(sessionId: string, skill: string): boolean;
  recordPreloadReceipts(sessionId: string, turnId: string, skills: readonly string[]): void;
  settlePreloadReceipts(sessionId: string, turnId: string, committed: boolean): number;
  clearSession(sessionId: string): number;
  clear(): void;
}
export declare function skillsHeldInHistory(messages: readonly unknown[]): ReadonlySet<string>;
export type ManagedSkillReceiptClearReason = 'compaction' | 'context_reset' | 'session_deleted';
export interface ManagedSkillReceiptLogger {
  info?(fields: Record<string, unknown>, message: string): void;
}
export declare function clearManagedSkillReceiptsOutsideHistory(receipts: ManagedSkillReceiptStore, input: {
  readonly sessionId: string;
  readonly messages: readonly unknown[];
  readonly reason: ManagedSkillReceiptClearReason;
  readonly logger?: ManagedSkillReceiptLogger;
}): number;
export declare function restoreManagedSkillReceiptsFromHistory(receipts: ManagedSkillReceiptStore, input: {
  readonly sessionId: string;
  readonly messages: readonly unknown[];
  readonly logger?: ManagedSkillReceiptLogger;
}): number;
export declare function logManagedSkillReceiptsCleared(logger: ManagedSkillReceiptLogger | undefined, input: {
  readonly sessionId: string;
  readonly reason: ManagedSkillReceiptClearReason;
  readonly cleared: number;
}): void;
export declare function logManagedSkillReceiptsRestored(logger: ManagedSkillReceiptLogger | undefined, input: {
  readonly sessionId: string;
  readonly restored: number;
  readonly skills: readonly string[];
}): void;
