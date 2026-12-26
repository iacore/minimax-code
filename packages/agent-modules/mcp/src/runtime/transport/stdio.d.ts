import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { StdioTransportConfig } from '../types.js';

export declare const MCP_STDIO_MAX_MESSAGE_BYTES: number;

export interface McpStdioTransportOptions {
  env?: Record<string, string>;
}

export declare function createStdioTransport(config: StdioTransportConfig, options?: McpStdioTransportOptions): Transport;

export declare function buildProcessEnv(
  configEnv?: Readonly<Record<string, string>>,
  injectedEnv?: Readonly<Record<string, string>>,
  base?: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform,
): Record<string, string>;
