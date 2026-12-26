import type {
  AgentEvent,
  AgentMessage,
  AgentTool,
  StreamFn,
  ThinkingLevel,
} from '@earendil-works/pi-agent-core';
import type { EventBridge } from '../event-bridge/index.js';
import type { TurnTerminationReason } from '../event-bridge/types.js';
import type { ToolExecutionContext } from '../tools/index.js';
import type { ContentReviewTurnState } from './content-review.js';
import type {
  PiAfterLlmCallHook,
  PiAfterToolCallHook,
  PiBeforeLlmCallHook,
  PiBeforeToolCallHook,
  PiLlmCallRecovery,
  PiOnLlmCallPreparedHook,
  PiOnHistoryChangedHook,
  PiOnStepEndHook,
  PiStepEndHookInput,
  PiToolExecutionStartHook,
  PiTurnFailureHook,
} from './hooks.js';
import type { LLMCallScope, LLMCallSettledEvent } from './llm-retry.js';
import type { LLMCallPreemptionState } from './llm-preemption.js';
import type { TurnMetricsRecorder } from './metrics.js';
import type {
  LLMModelConfig,
  PiEventWriter,
  PiTurnRunnerLogger,
  RunTurnInput as PiRunTurnInput,
} from './types.js';

export interface messageIDAllocator {
  allocateAssistantMessageId(sessionId: string, turnId: string): Promise<string>;
}

export interface turnDeps {
  allocator: messageIDAllocator;
  nowMs: () => number;
  logger: Required<PiTurnRunnerLogger>;
  metrics?: TurnMetricsRecorder;
  llmCapture?: LlmCaptureRecorder;
}

export interface LlmCaptureRecorder {
  wrapLogicalStreamFn(inner: StreamFn, settings: { scope: LLMCallScope }): StreamFn;
  observeCallSettled(event: LLMCallSettledEvent): void;
  observeAgentEvents(source: LlmCaptureAgentEventSource): void;
  drain?(): Promise<void>;
}

export interface LlmCaptureAgentEventSource {
  subscribe(listener: (event: AgentEvent) => void): () => void;
}

export interface ReplacedTurnFailure {
  readonly termination: TurnTerminationReason;
  readonly errorMessage: string;
}

export interface turnHooks {
  beforeLLM: readonly PiBeforeLlmCallHook[];
  onLLMPrepared: readonly PiOnLlmCallPreparedHook[];
  afterLLM: readonly PiAfterLlmCallHook[];
  turnFailure: readonly PiTurnFailureHook[];
  beforeTool: readonly PiBeforeToolCallHook[];
  onToolExecutionStart: readonly PiToolExecutionStartHook[];
  afterTool: readonly PiAfterToolCallHook[];
  onHistory: readonly PiOnHistoryChangedHook[];
  onStepEnd: readonly PiOnStepEndHook[];
}

export interface turnState<TCtx extends ToolExecutionContext = ToolExecutionContext> {
  input: PiRunTurnInput<TCtx>;
  llm: LLMModelConfig;
  writer: PiEventWriter;
  allocator: messageIDAllocator;
  logger: Required<PiTurnRunnerLogger>;
  metrics: TurnMetricsRecorder;
  bridge: EventBridge;
  hooks: turnHooks;
  tools: AgentTool[];
  streamFn: StreamFn;
  auxiliaryStreamFn?: StreamFn;
  thinkingLevel: ThinkingLevel;
  initialMessages: AgentMessage[];
  assistantMessageIds: WeakMap<AgentMessage, string>;
  blockedToolCalls: NonNullable<PiStepEndHookInput['blockedToolCalls']>[number][];
  syntheticResponse: { pending?: { readonly text: string; readonly reason: string } };
  rejectedAssistantMessages: Set<AgentMessage>;
  preemption: LLMCallPreemptionState;
  requestStoppedBeforeSend: boolean;
  recovery: {
    used: boolean;
    pending?: PiLlmCallRecovery;
    active?: PiLlmCallRecovery;
    lastRequest?: readonly AgentMessage[];
    lastRequestPrepared?: boolean;
    replaying?: boolean;
    turnFailureRecoveries: number;
    replacedFailure?: ReplacedTurnFailure;
    restoredFailure?: ReplacedTurnFailure;
  };
  contentReview: ContentReviewTurnState;
  nextEventId(kind: string): string;
  nextRuntimeSeq(): number;
}

export declare function newTurn<TCtx extends ToolExecutionContext>(
  input: PiRunTurnInput<TCtx>,
  deps: turnDeps,
): turnState<TCtx>;
