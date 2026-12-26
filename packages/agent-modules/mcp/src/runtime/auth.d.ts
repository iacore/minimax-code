export type McpAuthRequiredReason = 'auth_required' | 'insufficient_scope' | 'reauth_required';

/** Parameters parsed from a `WWW-Authenticate: Bearer` challenge. Never carries tokens. */
export interface McpAuthChallenge {
  readonly resourceMetadataUrl?: string;
  readonly scope?: string;
  readonly error?: string;
}

export declare class McpAuthRequiredError extends Error {
  override readonly name: 'McpAuthRequiredError';
  constructor(readonly reason: McpAuthRequiredReason, readonly challenge?: McpAuthChallenge, options?: ErrorOptions);
}

export declare function findMcpAuthRequiredError(error: unknown): McpAuthRequiredError | undefined;

export interface McpChallengeInput {
  readonly status: 401 | 403;
  readonly challenge: McpAuthChallenge;
  /** Access token the rejected request carried. */
  readonly usedToken?: string;
  /**
   * True when the rejected request was already the single replay with a token returned by a
   * previous `onChallenge`. The authorizer must not refresh again; it records the rejection and
   * throws `McpAuthRequiredError`.
   */
  readonly replayed?: boolean;
}

export interface McpRequestAuthorizer {
  /** Bearer for the MCP origin, or undefined when nothing is stored (no network). */
  authorize(signal?: AbortSignal): Promise<string | undefined>;
  /**
   * 401 or 403(insufficient_scope) from the MCP origin. Return a fresh token to replay once, or
   * throw McpAuthRequiredError / a plain connection error (network/5xx during refresh).
   */
  onChallenge(input: McpChallengeInput): Promise<string>;
}

/** Per-connection callback raised when the authorized fetch layer gives up on authorization. */
export type McpAuthRequiredListener = (error: McpAuthRequiredError) => void;
