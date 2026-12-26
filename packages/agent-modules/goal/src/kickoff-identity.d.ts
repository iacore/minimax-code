export declare const THREAD_GOAL_KICKOFF_PREFIX: 'thread-goal-kickoff:';
export declare const THREAD_GOAL_KICKOFF_ORIGIN_TYPE: 'thread-goal-kickoff';
export declare function readThreadGoalKickoffOriginRecord(value: unknown): Record<string, unknown> | undefined;
export declare function isThreadGoalKickoffQueueItem(item: {
  readonly clientRequestId?: string;
  readonly message: { readonly origin?: unknown };
}): boolean;
