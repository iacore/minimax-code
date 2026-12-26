import type { StreamFn } from '@earendil-works/pi-agent-core';
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  ProviderResponse,
} from '@earendil-works/pi-ai';
import type { LLMMetricErrorKind } from '@mavis/shared/llm-error-classifier';
import type { LLMCallScope } from './llm-retry.js';

export interface LLMCallFailure {
  readonly thrown?: unknown;
  readonly final?: AssistantMessage;
  readonly response?: ProviderResponse;
}

export interface LLMCallRetryDecision {
  readonly kind: 'terminal' | 'retry' | 'recover';
  readonly errorKind: LLMMetricErrorKind;
  readonly retryReason?: LLMMetricErrorKind;
  readonly retryAfterMs?: number;
}

export type MaybePromise<T> = T | Promise<T>;

export interface LLMCallLifecycle {
  open(input: {
    readonly identity: object;
    readonly callId: string;
    readonly sessionId: string;
    readonly turnId: string;
    readonly scope: LLMCallScope;
    readonly signal: AbortSignal;
    readonly deadlineAt?: number;
  }): Promise<LLMCallLease>;
}

export interface LLMCallLease {
  readonly signal: AbortSignal;
  wrapAttempt(inner: StreamFn): StreamFn;
  readonly classifyFailure?: (
    failure: LLMCallFailure,
  ) => MaybePromise<LLMCallRetryDecision | undefined>;
  readonly recover?: (input: {
    readonly signal: AbortSignal;
    readonly deadlineAt: number;
  }) => Promise<void>;
  close(): Promise<void>;
}

export declare function runWithLLMCallLifecycle(
  lifecycle: LLMCallLifecycle,
  input: Parameters<LLMCallLifecycle['open']>[0],
  run: (lease: LLMCallLease) => Promise<AssistantMessageEventStream>,
): Promise<AssistantMessageEventStream>;

export declare function withLLMStreamCleanup(
  source: AssistantMessageEventStream,
  owner: { readonly signal: AbortSignal; close(): Promise<void> },
): AssistantMessageEventStream;

export declare function abortLLMCallWithFailure(controller: AbortController, error: unknown): void;
