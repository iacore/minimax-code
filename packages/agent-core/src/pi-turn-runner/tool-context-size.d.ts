import type { AgentMessage } from '@earendil-works/pi-agent-core';

export declare function createToolContextHistogramBucketsByName(): Record<string, number[]>;

export interface ToolContextSizeEstimator {
  estimateTextTokens(text: string): number;
  estimateVisualTokens(): number;
}

export interface MeasuredToolValue {
  bytes: number;
  tokens?: number;
}

export interface ToolContextContribution {
  argumentBytes: number;
  argumentTokens?: number;
  resultBytes: number;
  resultTokens?: number;
}

export interface ToolContextBreakdown extends ToolContextContribution {
  itemCount: number;
  byTool: ReadonlyMap<string, ToolContextContribution>;
  largest?: {
    kind: 'arguments' | 'result';
    toolName: string;
    bytes: number;
    tokens?: number;
  };
}

export declare function measureToolArguments(
  value: unknown,
  estimator?: ToolContextSizeEstimator,
): MeasuredToolValue;

export declare function measureToolResult(
  value: unknown,
  estimator?: ToolContextSizeEstimator,
): MeasuredToolValue;

export declare function measureToolContext(
  messages: readonly AgentMessage[],
  estimator?: ToolContextSizeEstimator,
  normalizeToolName?: (toolName: string) => string,
): ToolContextBreakdown;
