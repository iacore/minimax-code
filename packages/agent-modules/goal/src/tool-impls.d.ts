import type { ToolExecutionContext, ToolImpl, ToolResult } from '@mavis/agent-core/tools';
import type { ThreadGoalBudgetLimits, ThreadGoalStore } from './store-port.js';
import type {
  CreateGoalToolDef,
  GetGoalToolDef,
  PauseGoalToolDef,
  PauseGoalToolInput,
  UpdateGoalToolDef,
  CreateGoalToolInput,
  GetGoalToolInput,
  UpdateGoalToolInput,
  UpdateGoalLimitField,
} from './tool-defs.js';
import type {
  GoalTurnSignal,
  ThreadGoalSignalCollectionResult,
  ThreadGoalState,
  ThreadGoalStatus,
} from './types.js';

export type ThreadGoalToolMutationListener = (
  goal: ThreadGoalState,
  previousStatus?: ThreadGoalStatus,
) => void;

export interface ThreadGoalSignalCollector {
  collect(context: ToolExecutionContext, signal: GoalTurnSignal): ThreadGoalSignalCollectionResult;
}

export interface ThreadGoalTokenBudgetMutationInput {
  readonly tokenBudget?: number | null;
  readonly requestLimit?: number | null;
  readonly activeSecondsLimit?: number | null;
  readonly expectedGoalId: string;
  readonly expectedUpdatedAt: number;
}

export interface ThreadGoalOwnLimits {
  readonly tokenBudget: number | null;
  readonly requestLimit: number | null;
  readonly activeSecondsLimit: number | null;
}

export type ThreadGoalLimitName = keyof ThreadGoalOwnLimits;

export type ThreadGoalTokenBudgetMutationResult =
  | {
      readonly updated: true;
      readonly goal: ThreadGoalState;
      readonly previousTokenBudget: number | null;
      readonly previousLimits?: ThreadGoalOwnLimits;
      readonly kept?: readonly ThreadGoalLimitName[];
      readonly resumed: boolean;
    }
  | {
      readonly updated: false;
      readonly error: string;
      readonly currentGoal?: ThreadGoalState;
    };

export interface ThreadGoalTokenBudgetMutationPort {
  updateTokenBudget(
    context: ToolExecutionContext,
    input: ThreadGoalTokenBudgetMutationInput,
  ): Promise<ThreadGoalTokenBudgetMutationResult>;
}

export type ThreadGoalLimitsResolver = (goal: ThreadGoalState) => ThreadGoalBudgetLimits;

export interface ThreadGoalPauseMutationPort {
  pauseActive(context: ToolExecutionContext): Promise<ThreadGoalState | undefined>;
}

export declare class PauseGoalTool
  implements ToolImpl<typeof PauseGoalToolDef.schema, ToolExecutionContext>
{
  constructor(store: ThreadGoalStore, pauseMutation?: ThreadGoalPauseMutationPort);
  execute(ctx: ToolExecutionContext, input: PauseGoalToolInput): Promise<ToolResult>;
}

export declare class CreateGoalTool
  implements ToolImpl<typeof CreateGoalToolDef.schema, ToolExecutionContext>
{
  constructor(store: ThreadGoalStore, onChanged?: ThreadGoalToolMutationListener);
  execute(ctx: ToolExecutionContext, input: CreateGoalToolInput): Promise<ToolResult>;
}

export declare class UpdateGoalTool
  implements ToolImpl<typeof UpdateGoalToolDef.schema, ToolExecutionContext>
{
  constructor(
    store: ThreadGoalStore,
    collector: ThreadGoalSignalCollector,
    budgetMutation?: ThreadGoalTokenBudgetMutationPort,
    limitsOf?: ThreadGoalLimitsResolver,
  );
  execute(ctx: ToolExecutionContext, input: UpdateGoalToolInput): Promise<ToolResult>;
}

export declare class GetGoalTool
  implements ToolImpl<typeof GetGoalToolDef.schema, ToolExecutionContext>
{
  constructor(store: ThreadGoalStore, limitsOf?: ThreadGoalLimitsResolver);
  execute(ctx: ToolExecutionContext, input: GetGoalToolInput): Promise<ToolResult>;
}
