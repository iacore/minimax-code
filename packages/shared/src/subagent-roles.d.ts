export type CanonicalSubagentRole = 'explore' | 'worker' | 'verifier';
export interface LocalSubagentRoleDefinition {
  whenToUse: string;
}
export declare const SUBAGENT_ROLES: Record<CanonicalSubagentRole, LocalSubagentRoleDefinition>;
export declare const CANONICAL_SUBAGENT_ROLES: CanonicalSubagentRole[];
export declare const RESERVED_SUBAGENT_NAMES: readonly string[];
export declare function isTrustedBuiltinCreationSource(value: unknown): boolean;
export declare function toAgentRequestRef(agent: { name?: unknown; creationSource?: unknown } | null | undefined): string | undefined;
export declare const AGENT_REQUEST_REF_DESCRIPTION: string;
export declare const LOCAL_MAVIS_AGENT_NAME_DESCRIPTION: string;
export declare function isCanonicalSubagentRole(value: string): value is CanonicalSubagentRole;
export declare function resolveCanonicalSubagentRole(requestedName: string): CanonicalSubagentRole | undefined;
export declare function roleDirectoryText(): string;
export declare function agentNameDescription(options?: { includeMavis?: boolean }): string;
