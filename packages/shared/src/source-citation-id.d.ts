export declare function compactToolCallCitationKey(toolCallId: string): string;
export declare function buildToolCallCitationId(sourceId: string, toolCallId: string): string;
export declare function findUniqueSingleSubstitutionCitationAlias(value: string, candidates: Iterable<string>): string | undefined;
export declare function resolveKnownCitationAlias(value: string, knownCitationIds: Iterable<string>, citationIdsByAlias: ReadonlyMap<string, string>): string;
