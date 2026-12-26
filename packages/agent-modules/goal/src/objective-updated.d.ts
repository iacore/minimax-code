import type { ThreadGoalState } from './types.js';

export declare const DEFAULT_OBJECTIVE_UPDATED_TEMPLATE: string;
export declare function renderObjectiveUpdatedPrompt(
  goal: Pick<ThreadGoalState, 'objective' | 'tokensUsed' | 'tokenBudget'>,
  template?: string,
): string;
