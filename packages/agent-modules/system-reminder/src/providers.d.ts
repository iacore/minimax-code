import type { ReminderPolicyEntry, ReminderProviderFn, SystemReminderInput } from './types.js';
import type { NudgeRegistry, DateFormatter } from './dependencies.js';
import type { SystemReminderRegistry } from './registry.js';

/** Cool-down between repeated cold-start reminder injections (per session+kind). */
export declare const COLD_START_COOLDOWN_MS: number;

/** Drop the canonical `Provider` suffix when comparing registry name to Apollo `reminder_name`. */
export declare function stripProviderSuffix(name: string): string;

/**
 * Look up the ReminderPolicyEntry that targets `providerName` in the per-turn
 * allowlist.
 */
export declare function findReminderPolicy(
  input: SystemReminderInput,
  providerName: string,
): ReminderPolicyEntry | undefined;

/**
 * Resolve the next backoff interval given a level (0-based emit count) and an
 * optional Apollo override sequence.
 */
export declare function effectiveInterval(
  level: number,
  override: ReadonlyArray<number | string> | undefined,
  defaultIntervals: readonly number[],
): number;

/** Resolve a single i32 ms override (number|string) with a fallback. */
export declare function effectiveMs(override: number | string | undefined, fallback: number): number;

/**
 * Normalise an optional i32 ms override (wire protocol emits `number | string`)
 * into `number | undefined`.
 */
export declare function effectiveMsOr(override: number | string | undefined): number | undefined;

/** Test helper — clear cool-down state. Not exported from the package public API. */
export declare function _resetColdStartCooldownForTests(): void;

/** Inject <agent-context> block with session/agent metadata. */
export declare const agentContextProvider: ReminderProviderFn;
/** Inject <peers_update> when peer list changes mid-session. */
export declare const peersUpdateProvider: ReminderProviderFn;
/** Inject <active-plan-reminder> for orchestrators who own one or more active team plans. */
export declare const activePlanReminderProvider: ReminderProviderFn;
/** Inject <memory-skill-reminder> with file size, skill-evolution routing trigger, and the three-question memory-layer attribution. */
export declare const memorySkillReminderProvider: ReminderProviderFn;
/** Inject the opt-in proactive-memory rubric on every eligible turn. */
export declare const proactiveMemoryProvider: ReminderProviderFn;
export declare function _resetMemorySkillReminderStateForTests(): void;
/** Inject <available_memory_topics> listing topic files with descriptions. */
export declare const memoryTopicsProvider: ReminderProviderFn;
/** Inject <cli-sunset-memory-notice> when the host flagged stored memory files as predating the mavis CLI removal. */
export declare const cliSunsetMemoryNoticeProvider: ReminderProviderFn;
/** Inject <persona_missing> for cold-start audiences when the agent has no real persona yet. */
export declare const personaMissingProvider: ReminderProviderFn;
/** Create a <branch-finish-alert> provider that renders finish timestamps using the host-injected local-date formatter. */
export declare function createBranchNotificationProvider(
  formatLocalDateTime: DateFormatter,
): ReminderProviderFn;
/** Inject session-scoped one-shot reminder bodies. */
export declare const pendingSessionRemindersProvider: ReminderProviderFn;
/** Remind agents to reconcile active TodoWrite items before final delivery. */
export declare const taskCompletionReminderProvider: ReminderProviderFn;
/** Inject evolution reminder (memory-write reminder only). */
export declare const evolutionReminderProvider: ReminderProviderFn;
/** Inject <bootstrap_check> for cold-start audiences in uninitialized workspaces. */
export declare const bootstrapProvider: ReminderProviderFn;
/** Inject <worktree-reminder> for cloud and legacy callers in a git checkout. */
export declare const worktreeReminderProvider: ReminderProviderFn;
/** Inject <team_memory> with sibling agent memory headings. */
export declare const teamMemoryProvider: ReminderProviderFn;
/** Inject <relevant-memory> with query-matched memory sections. */
export declare const relevantMemoryProvider: ReminderProviderFn;
/** Inject <user_memory_update> when user memory changes mid-session. */
export declare const userMemoryUpdateProvider: ReminderProviderFn;
/** Inject <agent_memory_update> when agent MEMORY.md changes mid-session. */
export declare const agentMemoryUpdateProvider: ReminderProviderFn;
/** Inject <memory_summary_update> when .summary.md is regenerated mid-session. */
export declare const memorySummaryUpdateProvider: ReminderProviderFn;
/** Inject <daily_memory_update> when daily digest changes mid-session. */
export declare const dailyMemoryUpdateProvider: ReminderProviderFn;
/** Inject <identity_update> when identity changes mid-session. */
export declare const identityUpdateProvider: ReminderProviderFn;
/** Inject <config_update> when agent config files change mid-session. */
export declare const configUpdateProvider: ReminderProviderFn;
export declare const inboundMetaProvider: ReminderProviderFn;
/** Inject <skill-evolution-channels> teaching block when skill-evolve is enabled. */
export declare const skillEvolutionChannelsProvider: ReminderProviderFn;
/** @deprecated Renamed to `skillEvolutionChannelsProvider` in v3. */
export declare const skillSignalReportingProvider: ReminderProviderFn;
export declare function _resetAsyncAuditStateForTests(): void;
/** Inject <async-audit> reminder on a turn-based schedule with exponential backoff. */
export declare const asyncAuditProvider: ReminderProviderFn;
export declare function _resetMediaOutputStateForTests(): void;
/** Inject <media-output-reminder> on a turn-based schedule with exponential backoff. */
export declare const mediaOutputReminderProvider: ReminderProviderFn;
export declare function _resetSecretEnvReminderStateForTests(): void;
/** Inject <secret-env> on turn 1 and whenever the secret name set changes mid-session. */
export declare const secretEnvReminderProvider: ReminderProviderFn;
/** Create a board-nudge provider that reads from the given NudgeRegistry. */
export declare function createBoardNudgeProvider(nudgeRegistry: NudgeRegistry): ReminderProviderFn;
/** Create a SystemReminderRegistry pre-loaded with all default providers. */
export declare function createDefaultRegistry(formatLocalDateTime: DateFormatter): SystemReminderRegistry;
