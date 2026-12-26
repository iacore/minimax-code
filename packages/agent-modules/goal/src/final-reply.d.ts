export declare const GOAL_FINAL_REPLY_INSTRUCTION: string;
export declare const GOAL_BUDGET_WRAP_UP_INSTRUCTION: string;
export declare const GOAL_TOKEN_BUDGET_WRAP_UP_INSTRUCTION: string;
export declare const GOAL_COMPLETION_TOOL_REFUSAL: string;
export declare const GOAL_FINAL_REPLY_RETRY_PROMPT: string;
export declare const GOAL_FINAL_REPLY_RETRY_REASON: 'goal_final_reply_empty';

export interface GoalFinalReplyTurn {
  readonly sessionId: string;
  readonly turnId: string;
}

export interface GoalFinalReplyResponse {
  readonly stopReason?: string;
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
}

export type GoalFinalReplyResponseDecision =
  | { readonly type: 'continue' }
  | { readonly type: 'retry'; readonly reason: string; readonly prompt: string };

export interface GoalFinalReplyGate {
  observeToolResult(
    turn: GoalFinalReplyTurn,
    run: object,
    result: { readonly toolName: string; readonly details: unknown; readonly isError: boolean },
  ): void;
  refuseToolCall(run: object): { readonly block: true; readonly reason: string } | undefined;
  reviewResponse(
    turn: GoalFinalReplyTurn,
    response: GoalFinalReplyResponse,
  ): GoalFinalReplyResponseDecision;
  endTurn(turn: GoalFinalReplyTurn): void;
}

export declare function isAcceptedGoalCompletionResult(result: {
  readonly toolName: string;
  readonly details: unknown;
  readonly isError: boolean;
}): boolean;

export interface GoalFinalReplyGateOptions {
  readonly worksForGoal?: (turn: GoalFinalReplyTurn) => boolean;
}

export declare function createGoalFinalReplyGate(
  options?: GoalFinalReplyGateOptions,
): GoalFinalReplyGate;
