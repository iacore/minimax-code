import type { IPluginCapabilityProvenance } from '@mavis/protocol';
import type {
  RuntimeTool,
  ToolCallProvenanceResolver,
} from '../tools/types.js';

export interface PluginCapabilityAttributionIndex {
  readonly directTools: ReadonlyMap<string, readonly IPluginCapabilityProvenance[]>;
  readonly deferredTools: ReadonlyMap<string, readonly IPluginCapabilityProvenance[]>;
  readonly skills: ReadonlyMap<string, readonly IPluginCapabilityProvenance[]>;
  readonly appProviders?: ReadonlyMap<string, readonly IPluginCapabilityProvenance[]>;
  readonly hostReferences?: ReadonlyMap<string, readonly IPluginCapabilityProvenance[]>;
}

export declare function createPluginCapabilityAttributionResolver(
  index: PluginCapabilityAttributionIndex,
): ToolCallProvenanceResolver;

export declare function attachPluginCapabilityAttribution<TTool extends RuntimeTool>(
  tools: readonly TTool[],
  index: PluginCapabilityAttributionIndex,
): TTool[];

export declare function normalizedPluginSkillAttributionKey(name: string): string;

export declare function selectPreferredAppPluginOwners<TPlugin extends { readonly name: string }>(
  provider: string,
  owners: readonly TPlugin[],
): readonly TPlugin[];
