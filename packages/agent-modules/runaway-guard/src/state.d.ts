import type { RunawayGuardRunIdentity, RunawayGuardSignalKind, RunawayGuardTurnSummary } from './contracts.js';

export interface ProgressStreak {
  readonly progressKey: string;
  readonly occurrences: number;
  readonly continuousPolling?: boolean;
  readonly reminderEligible?: boolean;
  readonly cursor?: number;
}

export interface ShadowState {
  readonly secret: Buffer;
  stepIndex: number;
  fingerprintSkippedCount: number;
  childStepsProjected: number;
  reminderAttempted: boolean;
  reminderInjected: boolean;
  readonly signalStats: Record<RunawayGuardSignalKind, { episodeCount: number; maxOccurrences: number; firstStepIndex?: number; lastStepIndex?: number }>;
  detectActionStreaks: Map<string, number>;
  pollingActionStreaks: Map<string, number>;
  detectResultStreaks: Map<string, number>;
  errorFamilyStreaks: Map<string, number>;
  progressStreaks: Map<string, ProgressStreak>;
  recentActionBatches: string[];
  activeAbabKey?: string;
}

export declare function clearDetectionStreaks(state: ShadowState): void;
export declare function recordMaxOccurrences(state: ShadowState, signalKind: RunawayGuardSignalKind, occurrences: number): void;
export declare function snapshotTurnSummary(ctx: RunawayGuardRunIdentity, state: ShadowState): RunawayGuardTurnSummary;
export declare function stateFor(states: Map<string, ShadowState>, ctx: RunawayGuardRunIdentity): ShadowState;
export declare function newShadowState(): ShadowState;
export declare function runKey(ctx: Pick<RunawayGuardRunIdentity, 'sessionId' | 'turnId'>): string;
