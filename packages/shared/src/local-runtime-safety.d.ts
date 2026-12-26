export interface SafetyCheckResult {
  readonly pass: boolean;
  readonly action?: 'allow' | 'reject' | 'replace' | 'guide';
  /** Model-only instruction; never project into user-visible events. */
  readonly guide_prompt?: string;
  /** Keep retries on V2 after a streaming-window V2 transport failure. */
  readonly retryWithV2?: boolean;
  readonly reason?: string;
  readonly suggestion?: string;
  readonly errorKind?: 'rejected' | 'api_error' | 'local_error' | 'auth_error';
}
export declare const SAFETY_SCENE: {
  readonly MessageOutput: 1;
  readonly StreamChunk: 2;
  readonly ThinkingContent: 3;
  readonly ConfigField: 205;
  readonly AgentConfigName: 'agent-config-name';
  readonly AgentConfigAvatar: 'agent-config-avatar';
  readonly CronTitle: 'cron-title';
  readonly ProjectName: 'project-name';
  readonly BunnyLedgerText: 'bunny-ledger-text';
  readonly BunnySpaceContext: 'bunny-space-context';
  readonly BunnyItemName: 'bunny-item-name';
  readonly BunnyItemGoal: 'bunny-item-goal';
  readonly BunnyTaskDispatch: 'bunny-task-dispatch';
  readonly BunnyTaskSummary: 'bunny-task-summary';
  readonly BunnyTaskCancelReason: 'bunny-task-cancel-reason';
  readonly BunnyTaskReport: 'bunny-task-report';
  readonly BunnyReviewConclusion: 'bunny-review-conclusion';
  readonly UserInput: 300;
};
export type SafetyScene = (typeof SAFETY_SCENE)[keyof typeof SAFETY_SCENE];
/** Review capability shared by v2 business owners. */
export type ContentSafetyReviewPort = (content: string, scene: SafetyScene) => Promise<SafetyCheckResult>;
export declare function reviewBlocks(result: SafetyCheckResult): boolean;
export declare function dialogReviewBlocks(result: SafetyCheckResult): boolean;
export declare function dialogReviewUnavailable(result: SafetyCheckResult): boolean;
export type SafetyAttachment =
  | { objectKey: string; fileUrl?: never; fileName?: string }
  | { fileUrl: string; objectKey?: never; fileName?: string };
export interface SafetyTextRequest {
  content: string;
  scene: SafetyScene;
  attachments?: SafetyAttachment[];
}
export interface SafetyV2Request {
  scene: import('./safety-check-v2.js').SafetyCheckV2Scene;
  content_text?: string;
  sessionId?: string;
  image_url?: string;
  files?: Array<{ file_url: string; file_name?: string }>;
}
export type SafetyV2Result =
  | { action: 'allow' }
  | { action: 'reject' }
  | { action: 'guide'; guidePrompt?: string }
  | { action: 'replace'; replacementText: string };
/** Legacy delivery borrows this capability; only V2 owns HTTP clients. */
export interface RuntimeContentSafetyCapability {
  review: ContentSafetyReviewPort;
  reviewText(input: SafetyTextRequest): Promise<SafetyCheckResult>;
  reviewV2(input: SafetyV2Request): Promise<SafetyV2Result>;
}
export declare function createDeferredContentSafetyCapability(): {
  capability: RuntimeContentSafetyCapability;
  bind(owner: RuntimeContentSafetyCapability): () => void;
};
