export interface McpNameCandidate {
  readonly key: string;
  readonly name: string;
}

export interface McpNameAssignments {
  readonly names: ReadonlyMap<string, string>;
  readonly errors: ReadonlyMap<string, string>;
}

export declare class McpNameRegistry {
  constructor(filePath?: string);
  assignServers(candidates: readonly McpNameCandidate[]): McpNameAssignments;
  assignTools(serverKey: string, rawNames: readonly string[]): McpNameAssignments;
}

export declare function configuredMcpNameKey(server: string): string;
export declare function pluginMcpNameKey(source: string, plugin: string, server: string): string;
