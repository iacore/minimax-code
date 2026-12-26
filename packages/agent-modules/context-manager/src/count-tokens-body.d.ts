import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Model, Tool } from '@earendil-works/pi-ai';

export interface CountTokensTextBlock {
  type: 'text';
  text: string;
}

export interface CountTokensMessage {
  role: 'user' | 'assistant';
  content: CountTokensTextBlock[];
}

export interface CountTokensRequestBody {
  model: string;
  max_tokens: number;
  stream: false;
  temperature: number;
  messages: CountTokensMessage[];
  system?: CountTokensTextBlock[];
  /** Tool declarations included in the count; omitted when the request has no tools. */
  tools?: CountTokensTool[];
}

/**
 * Tool declaration shape for the Messages-compatible count_tokens endpoint.
 * `input_schema` is the tool parameter JSON Schema.
 */
export interface CountTokensTool {
  name: string;
  description: string;
  input_schema: unknown;
}

/**
 * Build a count_tokens request body from the active transcript and the
 * SessionController-composed system prompt.
 */
export declare function buildCountTokensRequestBody(
  messages: AgentMessage[],
  systemPrompt: string | undefined,
  model: Model<Api>,
  tools?: Tool[],
): CountTokensRequestBody;

/**
 * CJK-aware char→token estimate used as the fallback when the remote endpoint
 * times out or fails.
 */
export declare function estimateCharsToTokensCjkAware(text: string): number;

/**
 * Fallback total-token estimate from the same body the remote call would send,
 * so the trigger sees a consistent shape whether or not the network succeeded.
 */
export declare function cjkFallbackTokens(
  messages: AgentMessage[],
  systemPrompt: string | undefined,
  model: Model<Api>,
  tools?: Tool[],
): number;

/**
 * Body-based variant of `cjkFallbackTokens` for callers that already built a
 * count_tokens body for the remote request.
 */
export declare function cjkFallbackTokensForBody(body: CountTokensRequestBody): number;
