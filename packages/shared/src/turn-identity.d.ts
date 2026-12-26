export declare const INTERNAL_TURN_ID_PREFIX: 'mavis-internal:';
export declare function createInternalTurnId(scope: string, id: string): string;
/** Public callers must not mint identities owned by runtime workflows. */
export declare function isServerOwnedTurnId(value: string): boolean;
