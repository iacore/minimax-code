import type { ReminderCandidates, RunawayGuardOptions, RunawayGuardRunIdentity } from './contracts.js';
import type { StepView } from './step-view.js';
import type { ShadowState } from './state.js';

export interface DetectionSinks {
  readonly ctx: RunawayGuardRunIdentity;
  readonly state: ShadowState;
  readonly observer: RunawayGuardOptions['onSignal'];
}

export declare function observeStep(view: StepView, sinks: DetectionSinks, remindAfterOccurrences?: number): ReminderCandidates;
