import type { ContextManagerSettings } from './types.js';

export declare const DEFAULT_CONTEXT_MANAGER_SETTINGS: ContextManagerSettings;

export declare function computeCompactionTriggerAt(input: {
  modelId?: string;
  contextWindow: number;
  perTurnMaxTokens: number;
  reserveTokens: number;
  safetyMarginTokens: number;
}): number;
