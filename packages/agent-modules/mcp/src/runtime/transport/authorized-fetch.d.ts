import type { McpAuthRequiredListener, McpRequestAuthorizer } from '../auth.js';

export interface AuthorizedFetchOptions {
  serverUrl: URL;
  fetchImpl: typeof fetch;
  /** Configured and host-provided headers; injected only on hops to the MCP origin. */
  originHeaders?: Record<string, string>;
  authorizer?: McpRequestAuthorizer;
  onAuthRequired?: McpAuthRequiredListener;
}

export declare function createAuthorizedFetch(options: AuthorizedFetchOptions): typeof fetch;
