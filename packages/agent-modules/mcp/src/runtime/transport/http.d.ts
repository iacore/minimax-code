import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpAuthRequiredListener, McpRequestAuthorizer } from '../auth.js';
import type { HttpTransportConfig, SseTransportConfig } from '../types.js';
import type { StandaloneSseOriginLimiter } from './standalone-sse-limiter.js';

export interface McpHttpTransportOptions {
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  authorizer?: McpRequestAuthorizer;
  /** Raised once the connection can no longer authorize; the pool closes the connection. */
  onAuthRequired?: McpAuthRequiredListener;
  /** Streamable HTTP only; bounds concurrent idle standalone GET SSE streams per origin. */
  standaloneSseLimiter?: StandaloneSseOriginLimiter;
}

export declare function createHttpTransport(
  config: HttpTransportConfig | SseTransportConfig,
  options?: McpHttpTransportOptions,
): Transport;
