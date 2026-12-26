import type { AssistantMessage } from '@earendil-works/pi-ai';

export declare const LLM_STREAM_FAILURE_DIAGNOSTIC_TYPE: 'mavis.llm_stream_failure';

export declare const LLM_STREAM_FAILURE_KINDS: readonly [
  'llm_first_event_timeout',
  'llm_stream_idle_timeout',
  'llm_empty_response',
  'llm_reply_loop',
];
export type LLMStreamFailureKind = (typeof LLM_STREAM_FAILURE_KINDS)[number];

type Diagnostic = NonNullable<AssistantMessage['diagnostics']>[number];

export declare function llmStreamFailureDiagnostic(
  kind: LLMStreamFailureKind,
  message: string,
  details?: Record<string, unknown>,
): Diagnostic;

export declare function withLLMStreamFailure(
  message: AssistantMessage,
  kind: LLMStreamFailureKind,
  errorMessage: string,
  details?: Record<string, unknown>,
): AssistantMessage;

export declare function readLLMStreamFailureKind(failure: {
  readonly final?: AssistantMessage;
  readonly thrown?: unknown;
}): LLMStreamFailureKind | undefined;
