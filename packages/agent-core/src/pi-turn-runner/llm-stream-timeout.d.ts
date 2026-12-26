import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { LLMStreamFailureKind } from './llm-stream-failure.js';

export interface LLMStreamTimeouts {
  readonly firstEventTimeoutMs: number;
  readonly idleTimeoutMs: number;
}

export interface LLMStreamTimeoutConfig {
  readonly firstEventTimeoutMs?: number;
  readonly streamIdleTimeoutMs?: number;
}

export declare const LLM_STREAM_TIMEOUT_MESSAGE_PREFIX: 'LLM request timed out';
export declare const LLM_RESUME_STALL_MESSAGE_PREFIX: 'LLM network connection lost after system resume';
export declare const LLM_RESUME_STALL_MS: number;

export interface LLMStreamResumeGuard {
  readonly onResume: (listener: () => void) => () => void;
  readonly stallMs: number;
}

export declare function resolveLLMStreamTimeouts(
  config?: LLMStreamTimeoutConfig,
  env?: Readonly<Record<string, string | undefined>>,
): LLMStreamTimeouts;

export declare function withLLMStreamTimeouts(
  inner: StreamFn | undefined,
  timeouts: LLMStreamTimeouts,
  resume?: LLMStreamResumeGuard,
): StreamFn;

export declare class LLMStreamTimeoutError extends Error {
  override readonly name: 'TimeoutError';
  readonly llmStreamFailure: true;
  readonly errorKind: 'timeout';
  readonly timeoutPhase: 'first' | 'idle';
  readonly code: Extract<
    LLMStreamFailureKind,
    'llm_first_event_timeout' | 'llm_stream_idle_timeout'
  >;
  constructor(
    message: string,
    code: Extract<LLMStreamFailureKind, 'llm_first_event_timeout' | 'llm_stream_idle_timeout'>,
  );
}
