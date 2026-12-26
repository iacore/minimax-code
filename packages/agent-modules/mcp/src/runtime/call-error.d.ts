export type McpCallErrorRaw =
  | { readonly code: number; readonly message: string; readonly data?: unknown }
  | { readonly name?: string; readonly message?: string; readonly code?: string };

export declare function describeMcpCallError(error: unknown): McpCallErrorRaw | undefined;
