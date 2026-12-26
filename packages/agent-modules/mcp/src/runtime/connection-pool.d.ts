import type {
  McpCallOptions,
  McpConnection,
  McpConnectionKey,
  McpConnectionTokenOverrides,
  McpPoolMetrics,
  McpRuntimeLogger,
  McpToolCallResult,
  McpToolInfo,
  ResolvedMcpServer,
  StderrLineObserver,
} from './types.js';

/**
 * Read a server's resolved (transport + enabled + timeout) descriptor.
 * Passed in by the host so the pool stays config-source agnostic.
 */
export interface McpServerLookup {
  getResolvedServer(serverName: string): ResolvedMcpServer | null;
}

export interface McpConnectionPoolOptions {
  idleTimeoutMs?: number;
  maxConcurrency?: number;
  /** Max concurrent standalone GET SSE streams per origin for streamable-http servers. */
  maxStandaloneSsePerOrigin?: number;
  logger?: McpRuntimeLogger;
  fetchImpl?: typeof fetch;
  /**
   * Optional host-injected metrics port. Absent = noop (zero behavior
   * change). Emits BARE metric names with bounded label sets only — never
   * the user-defined server name (see `McpPoolMetrics`).
   */
  metrics?: McpPoolMetrics;
}

/**
 * The call provably never reached the server (aborted before or while waiting for a permit).
 * Callers decide "safe to retry" with `instanceof`, never by matching the message.
 */
export declare class McpToolCallNotDispatchedError extends Error {
  constructor(serverName: string, toolName: string);
}

/**
 * The call was dispatched and the server did not answer within its timeout (the pool's own bound
 * or the SDK request timeout), while the caller's signal was not aborted. The tool may have run.
 */
export declare class McpToolCallTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(serverName: string, toolName: string, timeoutMs: number, options?: ErrorOptions);
}

export declare class McpConnectionPool {
  constructor(lookup: McpServerLookup, options?: McpConnectionPoolOptions);
  /**
   * Register an observer that receives every stderr line from every stdio
   * child. Returns an unsubscribe function. Observers must not throw —
   * exceptions are caught and logger.warn'd so a single bad observer cannot
   * stop the stderr drain loop or break the audit sink for other consumers.
   */
  addStderrObserver(observer: StderrLineObserver): () => void;
  listTools(serverName: string, tokenOverrides?: McpConnectionTokenOverrides, options?: McpCallOptions): Promise<McpToolInfo[]>;
  refreshTools(serverName: string, tokenOverrides?: McpConnectionTokenOverrides): Promise<McpToolInfo[]>;
  callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    tokenOverrides?: McpConnectionTokenOverrides,
    options?: McpCallOptions,
  ): Promise<McpToolCallResult>;
  startIdleCheck(): void;
  shutdown(): Promise<void>;
  reconnect(serverName: string, tokenOverrides?: McpConnectionTokenOverrides): Promise<McpConnection>;
  disconnect(serverName: string, tokenOverrides?: McpConnectionTokenOverrides): Promise<void>;
  getStats(serverName: string, tokenOverrides?: McpConnectionTokenOverrides): { active: number; pending: number; maxConcurrency: number };
}
