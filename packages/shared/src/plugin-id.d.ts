export declare const OFFICIAL_PLUGIN_MARKETPLACE: 'official';
export declare const LOCAL_PLUGIN_MARKETPLACE: 'local';
export declare const MAC_APPS_MARKETPLACE: '_mac-apps';
export interface PluginId {
  readonly name: string;
  readonly marketplace: string;
}
export interface PluginSelector {
  readonly name: string;
  readonly marketplace?: string;
}
export declare function formatPluginId(id: PluginId): string;
export declare function parsePluginSelector(value: string): PluginSelector;
export declare function pluginIdKey(id: PluginId): string;
export declare function samePluginId(left: PluginId, right: PluginId): boolean;
export declare function isBuiltInPluginMarketplace(marketplace: string): boolean;
export declare function isUserManagedPluginMarketplace(marketplace: string): boolean;
export declare function isValidPluginMarketplaceName(value: string): boolean;
export declare function isPluginMarketplaceId(value: string): boolean;
