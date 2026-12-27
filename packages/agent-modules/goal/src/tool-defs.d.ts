import type { ToolDefinition } from '@mavis/agent-core/tools';

export interface CreateGoalToolInput {
  objective: string;
  token_budget?: number;
}

export declare const CreateGoalToolDef: ToolDefinition & {
  readonly name: 'create_goal';
  readonly executionMode: 'sequential';
  readonly description: string;
};

export interface UpdateGoalToolInput {
  mode?: 'status' | 'token_budget';
  status?: 'complete' | 'blocked';
  summary?: string;
  token_budget?: number | null;
  request_limit?: number | null;
  active_seconds_limit?: number | null;
  expected_goal_id?: string;
  expected_updated_at?: number;
}

export declare const UpdateGoalToolDef: ToolDefinition & {
  readonly name: 'update_goal';
  readonly executionMode: 'sequential';
  readonly description: string;
};

export declare const UPDATE_GOAL_LIMIT_FIELDS: readonly [
  'token_budget',
  'request_limit',
  'active_seconds_limit',
];
export type UpdateGoalLimitField = (typeof UPDATE_GOAL_LIMIT_FIELDS)[number];

export declare function hasUpdateGoalTokenBudgetIntent(
  input: Readonly<{
    status?: unknown;
    token_budget?: unknown;
    request_limit?: unknown;
    active_seconds_limit?: unknown;
  }>,
): boolean;

export type UpdateGoalResolvedMode = 'status' | 'token_budget' | 'mixed' | 'none';

export declare function resolveUpdateGoalMode(
  input: Readonly<{
    mode?: unknown;
    status?: unknown;
    token_budget?: unknown;
    request_limit?: unknown;
    active_seconds_limit?: unknown;
  }>,
): UpdateGoalResolvedMode;

export interface GetGoalToolInput {}

export declare const GetGoalToolDef: ToolDefinition & {
  readonly name: 'get_goal';
  readonly executionMode: 'parallel';
  readonly description: string;
};

export interface PauseGoalToolInput {}

export declare const PauseGoalToolDef: ToolDefinition & {
  readonly name: 'pause_goal';
  readonly executionMode: 'sequential';
  readonly description: string;
};
