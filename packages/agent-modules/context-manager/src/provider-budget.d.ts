export declare function resolveDynamicMaxTokens(input: {
  readonly contextWindow: number;
  readonly configuredMaxTokens: number;
  readonly estimatedContextTokens: number;
}): number;

export declare function resolveCompactionTokenBudget(input: {
  readonly contextWindow: number;
  readonly configuredMaxOutputTokens: number;
  /**
   * User `contextManagement.compactionTriggerAt`. It can only lower the
   * automatic trigger; invalid values are ignored like an unset setting.
   */
  readonly compactionTriggerAt?: number | undefined;
}): { readonly providerInputLimit: number; readonly automaticTriggerAt: number };

/**
 * `compactionTriggerAt` accepts a window ratio in (0, 1] or an absolute token
 * count as an integer above 1. Anything else, such as 1.5, is invalid.
 */
export declare function isValidCompactionTriggerSetting(value: number): boolean;

/** Resolves the user setting to tokens, or undefined when it should be ignored. */
export declare function resolveConfiguredCompactionTrigger(value: number | undefined, contextWindow: number): number | undefined;

export type SegmentRebuildShares = {
  readonly summary: number;
  readonly recentTurns: number;
  readonly userWords: number;
  readonly ledger: number;
  readonly spaces: number;
  readonly status: number;
};

/**
 * E, S, B and G of the segment compaction profile. One formula computes them for the runtime
 * and the Desktop settings hint (`@mavis/shared/segment-context-budget`); the runtime passes its
 * result in here.
 */
export interface SegmentForegroundBudget {
  readonly effectiveWindow: number;
  readonly softLine: number;
  readonly rebuildBudget: number;
  readonly segmentGrowth: number;
}

export interface SegmentCompactionTokenBudget extends SegmentForegroundBudget {
  /** Per-part hard caps inside B. */
  readonly shares: SegmentRebuildShares;
  /** The existing synchronous trigger (80% of the window), without the user setting. */
  readonly hardLine: number;
  /** The existing conservative Provider input limit. */
  readonly providerInputLimit: number;
}

export declare function resolveSegmentCompactionBudget(input: {
  readonly contextWindow: number;
  readonly configuredMaxOutputTokens: number;
  readonly foreground: SegmentForegroundBudget;
}): SegmentCompactionTokenBudget;
