import type { ReminderCandidates, RunawayGuardReminder, RunawayGuardReminderSignalKind, RunawayGuardRunIdentity, RunawayGuardSignalKind } from './contracts.js';
import type { ShadowState } from './state.js';

export declare function takePreferredReminder(candidates: ReminderCandidates, ctx: RunawayGuardRunIdentity, state: ShadowState, afterOccurrences: number): RunawayGuardReminder | undefined;
export declare function isReminderSignalKind(signalKind: RunawayGuardSignalKind): signalKind is RunawayGuardReminderSignalKind;
