export declare function getKnownThinkingEffortRank(effort: string): number | undefined;
export declare const PROVIDER_DEFAULT_THINKING_EFFORT: 'default';
export declare function isThinkingEffortUnset(value: unknown): boolean;
export declare function declaresDefaultEffortOption(options: readonly string[] | undefined): boolean;
export declare function withProviderDefaultEffortOption(options: readonly string[]): string[];
export declare function isThinkingEffortDisabled(value: unknown): boolean;
export declare function sortThinkingEffortOptions(options: readonly string[]): string[];
export declare function normalizeThinkingEffortList(values: readonly unknown[]): string[];
