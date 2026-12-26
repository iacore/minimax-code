import type { ContextUsageComponent, ContextUsagePromptRange } from '@mavis/agent-core/protocol';

export interface PreparedContextUsageEstimate {
  readonly valid: boolean;
  readonly usedTokens: number;
  readonly components: readonly ContextUsageComponent[];
}

export declare function estimatePreparedContextUsage(input: {
  readonly systemPrompt: string;
  readonly tools: readonly unknown[];
  readonly messagesTokens: number;
  readonly promptRanges: readonly ContextUsagePromptRange[];
}): PreparedContextUsageEstimate;

/** Reads the context-window aliases used by supported model configurations. */
export declare function readContextWindowTokens(model: unknown): number | undefined;
