import type { AgentMessage, StreamFn } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { PiBeforeLlmCallAppendMessage } from './hooks.js';
import type { TurnRequestPhase } from './turn-timing.js';

export type LLMCallPreemptionResult = 'preempted' | 'not-streaming';

export interface LLMCallPreemptionTarget {
  preempt(): LLMCallPreemptionResult;
}

export interface LLMCallPreemption {
  request(): LLMCallPreemptionResult;
  bind(target: LLMCallPreemptionTarget): () => void;
  readonly onResponseDiscarded?: (messageId: string) => void | Promise<void>;
  readonly onResendFallback?: () => void | Promise<void>;
  readonly wakeReasons?: () => readonly string[];
  readonly deliversOnToolStart?: (toolName: string, args: unknown) => boolean;
}

export declare function createLLMCallPreemption(
  options?: Pick<
    LLMCallPreemption,
    'onResponseDiscarded' | 'onResendFallback' | 'wakeReasons' | 'deliversOnToolStart'
  >,
): LLMCallPreemption;

export declare const LLM_CALL_PREEMPTED_CUSTOM_TYPE: 'llm_call_preempted';
export declare const LLM_CALL_PREEMPTED_NOTICE: string;

export interface LLMCallPreemptedNoticeInput {
  readonly timestamp: number;
  readonly discardedSummary?: string;
  readonly wakeReasons?: readonly string[];
  readonly delivered?: boolean;
}

export declare function llmCallPreemptedNotice(
  input: LLMCallPreemptedNoticeInput,
): PiBeforeLlmCallAppendMessage;

export declare function summarizeDiscardedResponse(
  message: Pick<AssistantMessage, 'content'> | undefined,
): string | undefined;

export interface LLMCallPreemptionState {
  active?: { preempt(): boolean };
  discardMessage?: AgentMessage;
  deliveredInCall?: true;
  discarded?: Omit<LLMCallPreemptedNoticeInput, 'timestamp'>;
  resumePending?: true;
  resendPhase?: TurnRequestPhase;
}

export declare function withLLMCallPreemption(
  inner: StreamFn | undefined,
  state: LLMCallPreemptionState,
  nowMs: () => number,
  readWakeReasons?: () => readonly string[],
): StreamFn;

export declare function isLLMCallPreempted(signal: AbortSignal | undefined): boolean;

export declare class LLMCallPreemptedError extends Error {
  override readonly name: 'AbortError';
  constructor();
}
