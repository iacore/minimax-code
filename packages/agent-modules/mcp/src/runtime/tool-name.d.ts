export declare const MCP_RUNTIME_TOOL_NAME_MAX_LENGTH: number;
export declare const MCP_RUNTIME_SERVER_SEGMENT_MAX_LENGTH: number;
export declare function normalizeMcpNameSegment(value: string, kind: 'server' | 'tool'): string;
export declare function buildMcpToolRuntimeName(serverName: string, toolName: string): string;
export declare function buildMcpServerRuntimeName(serverName: string): string;
export declare function shortenMcpNameSegment(segment: string, max: number, kind: 'server' | 'tool'): string;
