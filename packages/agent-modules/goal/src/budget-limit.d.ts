import type { ThreadGoalState } from './types.js';

export declare const DEFAULT_BUDGET_LIMIT_TEMPLATE: string;
export declare function renderBudgetLimitPrompt(
  goal?: Pick<ThreadGoalState, 'objective' | 'timeUsedSeconds' | 'tokensUsed' | 'tokenBudget'>,
  template?: string,
): string;
