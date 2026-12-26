export declare const DEFAULT_MAX_FINGERPRINT_BYTES: number;
export declare function fingerprintWithinBudget(secret: Buffer, value: unknown, maxBytes: number): string | undefined;
export declare function fingerprint(secret: Buffer, value: string): string;
export declare function isRecord(value: unknown): value is Readonly<Record<string, unknown>>;
export declare function positiveInteger(value: number, field: string): number;
