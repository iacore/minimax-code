export declare const SEGMENT_REBUILD_BUDGET_CAP_TOKENS: number;
export declare const SEGMENT_SYSTEM_LAYER_ESTIMATE_TOKENS: number;
export declare const SEGMENT_MEMORY_LAYER_TOKENS: number;
export declare const COORDINATOR_MIN_GROWTH_TOKENS: number;
export interface SegmentContextBudget {
  readonly effectiveWindow: number;
  readonly softLine: number;
  readonly rebuildBudget: number;
  readonly segmentGrowth: number;
}
export declare function resolveSegmentContextBudget(input: {
  readonly contextWindow: number;
  readonly maxOutputTokens?: number | undefined;
  readonly systemTokens?: number;
  readonly memoryTokens?: number;
}): SegmentContextBudget;
export declare function isWeakCoordinatorModel(input: {
  readonly contextWindow: number;
  readonly maxOutputTokens?: number | undefined;
}): boolean;
