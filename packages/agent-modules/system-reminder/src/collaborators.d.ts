import type { NudgeRegistry } from './dependencies.js';

/** Optional defaults for SR collaborators. Tests can read these via the getters. */
export interface SystemReminderHostUtils {
  /**
   * Host-side `NudgeRegistry` (or any compatible stub). Recorded so that
   * downstream helpers and tests can grab the same instance without having to
   * thread it through every call site. Constructor injection on
   * `createBoardNudgeProvider(registry)` remains the canonical wiring.
   */
  nudgeRegistry?: NudgeRegistry;
}

export declare function configureSystemReminderHost(opts: SystemReminderHostUtils): void;
export declare function getDefaultNudgeRegistry(): NudgeRegistry | null;
export declare function _resetSystemReminderHostForTests(): void;
