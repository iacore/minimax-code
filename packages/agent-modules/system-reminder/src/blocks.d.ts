import type {
  AgentEnv,
  AgentIdentity,
  ActivePlanSummary,
  CliSunsetMemoryNotice,
  MemorySkillReminderStatus,
  MemoryTopicSummary,
  PeerInfo,
  SkillEntry,
} from './types.js';

/** Format peer sessions grouped by agent — used in agent-context and peers_update. */
export declare function formatPeersAggregated(peers: PeerInfo[]): string;

export declare function buildAgentContextBlock(env: AgentEnv, opts?: { teamModeOff?: boolean }): string;

/** Slim agent-context for subsequent messages — only dynamic/critical fields. */
export declare function buildSlimAgentContextBlock(env: AgentEnv): string;

/** `<agent-context>` line of a task child whose result the runtime delivers to the parent. */
export declare const RUNTIME_MANAGED_RESULT_DELIVERY_LINE: string;

export declare function buildPeersUpdateBlock(peers: PeerInfo[]): string;

/** Build a <memory-skill-reminder> block with file path, size, and line count. */
export declare function buildMemorySkillReminder(
  status: MemorySkillReminderStatus | undefined,
  opts?: {
    skillEvolveEnabled?: boolean;
    skillProposalEnabled?: boolean;
    scene?: 'cloud' | 'local' | undefined;
    dataDir?: string;
  },
): string;

export declare function buildCliSunsetMemoryNoticeBlock(notice: CliSunsetMemoryNotice | undefined): string;

/** Build an <available_memory_topics> block listing topic files with frontmatter descriptions. */
export declare function buildMemoryTopicsBlock(
  topics: readonly MemoryTopicSummary[] | undefined,
): string;

export declare function buildIdentityUpdateBlock(identity: AgentIdentity): string;

export declare function buildConfigUpdateBlock(): string;

export declare function buildBootstrapBlock(
  workspaceDir?: string,
  opts?: { scene?: 'cloud' | 'local' | undefined },
): string;

export declare function buildTeamMemoryBlock(index: string): string;

export declare function buildEvolutionReminderBlock(reminder: string): string;

export declare function buildRelevantMemoryBlock(memory: string): string;

/** Build the opt-in hot-path rubric for deciding whether this turn created durable memory. */
export declare function buildProactiveMemoryBlock(): string;

export declare function buildUserMemoryUpdateBlock(userMemory: string): string;

export declare function buildAgentMemoryUpdateBlock(memory: string): string;

export declare function buildMemorySummaryUpdateBlock(summary: string): string;

export declare function buildDailyMemoryUpdateBlock(dailyMemory: string): string;

export declare function buildPersonaMissingBlock(
  personaPath: string,
  agentName: string,
  opts?: { scene?: 'cloud' | 'local' | undefined },
): string;

/** Build an inbound metadata block for injection into <system-reminder>. */
export declare function buildInboundMetaBlock(meta: Record<string, unknown>): string;

/** Build an <available_skills> block listing agent skills. */
export declare function buildSkillsBlock(skills: SkillEntry[]): string;

/** Build a <skill-evolution-channels> block. */
export declare function buildSkillEvolutionChannelsBlock(opts?: { skillProposalEnabled?: boolean }): string;

/** Backward-compatible alias for the renamed block builder. */
export declare function buildSkillSignalReportingBlock(): string;

/** Build an <active-plan-reminder> block. */
export declare function buildActivePlanReminderBlock(plans: ActivePlanSummary[]): string;

export declare function buildAsyncAuditBlock(): string;

/** Periodic reminder of the current surface's system-prompt delivery protocol. */
export declare function buildMediaOutputReminderBlock(_opts?: {
  scene?: 'cloud' | 'local' | undefined;
}): string;

/** Build a <task-completion-reminder> block for active TodoWrite state. */
export declare function buildTaskCompletionReminderBlock(summary: {
  total: number;
  active: number;
  completed: number;
  cancelled: number;
}): string;

/** Build an <engine-nudge> block for system-reminder injection. */
export declare function buildBoardNudgeBlock(boardPath: string): string;

/** Build a <worktree-reminder> block for git workspaces. */
export declare function buildWorktreeReminderBlock(): string;

/** Build a <secret-env> block listing the encrypted secret env var names the agent can reference. */
export declare function buildSecretEnvBlock(names: readonly string[]): string;
