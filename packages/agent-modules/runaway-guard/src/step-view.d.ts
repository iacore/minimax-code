import type { PiStepEndHookInput } from '@mavis/agent-core/pi-turn-runner';
import type { RunawayGuardToolPolicy, RunawayGuardToolPolicyKind, RunawayGuardTrustedToolProvenance, RunawayGuardVerifiedToolProgress } from './contracts.js';
import type { ShadowState } from './state.js';

export interface StepView {
  readonly detectActionKeys: readonly string[];
  readonly pollingActionKeys: readonly string[];
  readonly detectResultKeys: readonly string[];
  readonly errorFamilyKeys: readonly string[];
  readonly remindableErrorFamilyKeys: ReadonlySet<string>;
  readonly progress: readonly ProgressView[];
  readonly detectActionBatchKey?: string;
}

export type ProgressView = ProgressObservationView | ProgressResetView | ProgressInterruptView;

interface ProgressObservationView {
  readonly type: 'observation';
  readonly kind: Exclude<RunawayGuardToolPolicyKind, 'exempt'>;
  readonly loopKey: string;
  readonly progressKey: string;
  readonly verifiedProgress: boolean;
  readonly continuousPolling: boolean;
  readonly reminderEligible: boolean;
  readonly cursor?: number;
}

interface ProgressResetView {
  readonly type: 'reset';
  readonly loopKey: string;
}

interface ProgressInterruptView {
  readonly type: 'interrupt';
}

export declare function projectStep(
  message: PiStepEndHookInput['message'],
  toolResults: PiStepEndHookInput['toolResults'],
  state: ShadowState,
  policies: ReadonlyMap<string, RunawayGuardToolPolicy>,
  maxBytes: number,
  verifiedProgressByCallId: ReadonlyMap<string, RunawayGuardVerifiedToolProgress>,
  trustedToolProvenanceByCallId: ReadonlyMap<string, RunawayGuardTrustedToolProvenance>,
  blockedToolCalls?: PiStepEndHookInput['blockedToolCalls'],
): StepView;
export declare function toolCallIdsFromMessage(message: PiStepEndHookInput['message']): readonly string[];
export declare function verifiedProgressMap(values: readonly RunawayGuardVerifiedToolProgress[], expected: ReadonlySet<string>): ReadonlyMap<string, RunawayGuardVerifiedToolProgress>;
export declare function verifiedProgressMapBestEffort(values: readonly RunawayGuardVerifiedToolProgress[], expected: ReadonlySet<string>): ReadonlyMap<string, RunawayGuardVerifiedToolProgress>;
export declare function trustedToolProvenanceMap(values: readonly RunawayGuardTrustedToolProvenance[], expected: ReadonlySet<string>): ReadonlyMap<string, RunawayGuardTrustedToolProvenance>;
export declare function trustedToolProvenanceMapBestEffort(values: readonly RunawayGuardTrustedToolProvenance[], expected: ReadonlySet<string>): ReadonlyMap<string, RunawayGuardTrustedToolProvenance>;
