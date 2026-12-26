/** Durable plugin identity shared by Composer history and Runtime selection. */
export declare function buildPluginId(name: string, source: 'official' | 'builtin' | 'local'): string;
export interface PluginMention {
  readonly pluginId: string;
  readonly label: string;
  readonly start: number;
  readonly end: number;
}
export declare function serializePluginMention(pluginId: string, label: string): string;
export declare function parsePluginMentions(text: string): PluginMention[];
