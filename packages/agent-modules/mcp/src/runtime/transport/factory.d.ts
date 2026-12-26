import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpAuthRequiredListener, McpRequestAuthorizer } from '../auth.js';
import type { TransportConfig } from '../types.js';
import type { StandaloneSseOriginLimiter } from './standalone-sse-limiter.js';

export interface McpTransportFactoryOptions {
  env?: Record<string, string>;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  /** http/sse only; ignored for stdio (stdio servers take credentials from env). */
  authorizer?: McpRequestAuthorizer;
  onAuthRequired?: McpAuthRequiredListener;
  /** http only; ignored for stdio and legacy sse. */
  standaloneSseLimiter?: StandaloneSseOriginLimiter;
}

export declare function createTransport(config: TransportConfig, options?: McpTransportFactoryOptions): Transport;
