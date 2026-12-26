import type { AssistantMessage } from '@earendil-works/pi-ai';

export declare const LLM_PARTIAL_STREAM_RESET: unique symbol;
export declare const LLM_AWAIT_PARTIAL_STREAM_RESET: unique symbol;
export declare const LLM_IN_FLIGHT_REQUEST_HEADERS: unique symbol;

export declare function readInFlightRequestHeaders(
  options: unknown,
): Readonly<Record<string, string>> | undefined;

/** What the transport reports when it abandons a streaming attempt. */
export interface AbandonedStreamAttempt {
  readonly abandoned: AssistantMessage;
  readonly settle?: () => void;
}

export declare function readAbandonedStreamAttempt(event: unknown): AssistantMessage | undefined;
export declare function settleAbandonedStreamAttempt(event: unknown): void;
export declare function isLLMPartialStreamResetEvent(event: unknown): boolean;

export declare const ABANDONED_STREAM_CLOSING: unique symbol;
export declare function markAbandonedStreamClosing<T extends object>(event: T): T;
export declare function isAbandonedStreamClosingEvent(event: unknown): boolean;
export declare function isAbandonedStreamClosingMessage(message: unknown): boolean;
