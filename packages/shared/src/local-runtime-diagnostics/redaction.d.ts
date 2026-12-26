import type { ObservabilityRedactionPolicy } from './types.js';
export declare function isSensitiveObservabilityKey(key: string): boolean;
export declare function maskObservabilitySecret(value: string): string;
export declare function maskUrlCredentials(value: string): string;
export declare function sanitizeObservabilityText(value: string): string;
export declare function createDefaultObservabilityRedactionPolicy(): ObservabilityRedactionPolicy;
export declare const DEFAULT_OBSERVABILITY_REDACTION_POLICY: ObservabilityRedactionPolicy;
