import type {
  GoalTurnBinding,
  LastVerificationV1,
  LastWorkerProposalV1,
  ThreadGoalAttachment,
  ThreadGoalState,
  ThreadGoalStatus,
  ThreadGoalStatusReason,
} from './types.js';

export interface ThreadGoalCreateInput {
  readonly sessionId: string;
  readonly objective: string;
  readonly tokenBudget?: number | null;
  readonly kickoffAttachments?: readonly ThreadGoalAttachment[];
  readonly objectiveResources?: readonly ThreadGoalAttachment[];
}

export interface ThreadGoalPatchInput {
  readonly status?: ThreadGoalStatus;
  readonly objective?: string;
  readonly objectiveResources?: readonly ThreadGoalAttachment[];
  readonly expectedGoalId?: string;
  readonly tokenBudget?: number | null;
  readonly requestLimit?: number | null;
  readonly activeSecondsLimit?: number | null;
  readonly statusReason?: ThreadGoalStatusReason | null;
  readonly rejectIfCurrentStatus?: ThreadGoalStatus;
  readonly rejectIfObjectiveChangedFrom?: string;
  readonly rejectIfUpdatedAtChangedFrom?: number;
}

export type ThreadGoalBudgetDimension = 'token' | 'main_turn' | 'active_time';

export interface ThreadGoalBoundUsageDelta {
  readonly tokens: number;
  readonly activeSeconds: number;
  readonly mainTurns: 0 | 1;
}

export interface ThreadGoalBudgetLimits {
  readonly tokens: number | null;
  readonly mainTurns: number | null;
  readonly activeSeconds: number | null;
}

export type ThreadGoalBudgetCheckResult =
  | { readonly decision: 'allow' }
  | { readonly decision: 'steer'; readonly message: string }
  | { readonly decision: 'stop'; readonly message: string };

export type ThreadGoalBoundUsageStaleReason = 'missing_goal' | 'goal_epoch' | 'objective_digest';

export interface ThreadGoalBoundUsageResult {
  readonly goal?: ThreadGoalState;
  readonly decisionEpoch?: number;
  readonly transitioned?: ThreadGoalBudgetDimension | null;
  readonly staleReason?: ThreadGoalBoundUsageStaleReason;
}

export interface ThreadGoalSettleBoundTurnInput {
  readonly goalId: string;
  readonly expectedEpoch: number;
  readonly objectiveDigest: string;
  readonly next: {
    readonly status: Exclude<ThreadGoalStatus, 'active'>;
    readonly statusReason: ThreadGoalStatusReason;
    readonly usageRecoveryAtMs?: number;
  };
  readonly workerProposal?: ThreadGoalWorkerProposalInput;
}

export type ThreadGoalWorkerProposalInput = Pick<
  LastWorkerProposalV1,
  'type' | 'turnId' | 'summary'
>;

export type ThreadGoalDecisionStaleReason = ThreadGoalBoundUsageStaleReason | 'goal_status';

export type ThreadGoalDecisionResult =
  | {
      readonly status: 'settled';
      readonly goal: ThreadGoalState;
      readonly decisionEpoch: number;
    }
  | {
      readonly status: 'stale';
      readonly staleReason: ThreadGoalDecisionStaleReason;
      readonly goal?: ThreadGoalState;
    };

export interface ThreadGoalRecordVerificationInput {
  readonly goalId: string;
  readonly expectedEpoch: number;
  readonly objectiveDigest: string;
  readonly result: LastVerificationV1;
  readonly repeatedNotMetLimit: number;
  readonly workerProposal?: ThreadGoalWorkerProposalInput;
  readonly decision?: {
    readonly status: Exclude<ThreadGoalStatus, 'active'>;
    readonly statusReason: ThreadGoalStatusReason;
  };
}

export interface ThreadGoalBoundStoreOperations {
  bumpBoundUsage(
    binding: GoalTurnBinding,
    delta: ThreadGoalBoundUsageDelta,
    limits: ThreadGoalBudgetLimits,
  ): Promise<ThreadGoalBoundUsageResult>;
  settleBoundTurn(input: ThreadGoalSettleBoundTurnInput): Promise<ThreadGoalDecisionResult>;
  recordVerification(input: ThreadGoalRecordVerificationInput): Promise<ThreadGoalDecisionResult>;
}

export type ThreadGoalToolActivity = 'used' | 'repeated' | 'rerun' | 'absent' | 'unknown';

export interface ThreadGoalBreakerInput {
  readonly expectedEpoch: number;
  readonly fingerprint: string | null;
  readonly toolActivity: ThreadGoalToolActivity;
  readonly limit: number;
  readonly pauseReason?: Extract<
    ThreadGoalStatusReason,
    'paused(no_progress)' | 'paused(no_progress_after_completion_claim)'
  >;
}

export type ThreadGoalBreakerCause = 'repeated_reply' | 'no_tool' | 'repeated_tool';

export type ThreadGoalBreakerStaleReason = 'missing_goal' | 'goal_epoch' | 'goal_status';

export type ThreadGoalBreakerResult =
  | {
      readonly action: 'none' | 'nudge' | 'pause';
      readonly goal: ThreadGoalState;
      readonly epoch: number;
      readonly cause?: ThreadGoalBreakerCause;
    }
  | {
      readonly action: 'stale';
      readonly staleReason: ThreadGoalBreakerStaleReason;
      readonly goal?: ThreadGoalState;
    };

export interface ThreadGoalStore {
  getBySession(sessionId: string): Promise<ThreadGoalState | undefined>;
  getById(goalId: string): Promise<ThreadGoalState | undefined>;
  create(input: ThreadGoalCreateInput): Promise<ThreadGoalState>;
  patch(goalId: string, input: ThreadGoalPatchInput): Promise<ThreadGoalState>;
  updateBreaker(goalId: string, input: ThreadGoalBreakerInput): Promise<ThreadGoalBreakerResult>;
  recordVerification(input: ThreadGoalRecordVerificationInput): Promise<ThreadGoalDecisionResult>;
  delete(goalId: string): Promise<void>;
}

export declare class ThreadGoalAlreadyExistsError extends Error {
  readonly existingGoalId: string;
  constructor(existingGoalId: string);
}

export declare class ThreadGoalStatusConflictError extends Error {
  readonly goalId: string;
  readonly currentStatus: ThreadGoalStatus;
  constructor(goalId: string, currentStatus: ThreadGoalStatus);
}

export declare class ThreadGoalObjectiveConflictError extends Error {
  readonly goalId: string;
  readonly expectedObjective: string;
  readonly currentObjective: string;
  constructor(goalId: string, expectedObjective: string, currentObjective: string);
}

export declare class ThreadGoalBudgetLimitedError extends Error {
  readonly code: 'GOAL_BUDGET_LIMITED';
  readonly goalId: string;
  constructor(goalId: string);
}

export declare class ThreadGoalTokenBudgetExhaustedError extends Error {
  readonly code: 'GOAL_TOKEN_BUDGET_EXHAUSTED';
  readonly goalId: string;
  readonly tokensUsed: number;
  readonly tokenBudget: number;
  constructor(goalId: string, tokensUsed: number, tokenBudget: number);
}

export declare class ThreadGoalEpochConflictError extends Error {
  readonly code: 'GOAL_EPOCH_CONFLICT';
  readonly goalId: string;
  readonly expectedUpdatedAt: number;
  readonly currentUpdatedAt: number;
  constructor(goalId: string, expectedUpdatedAt: number, currentUpdatedAt: number);
}
