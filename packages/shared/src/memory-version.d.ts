export interface MemoryVersionConfig {
  readonly v2_enabled?: boolean;
  readonly v2?: {
    readonly enabled?: unknown;
    readonly writeEnabled?: unknown;
    readonly recallEnabled?: unknown;
  };
}
export declare function explicitMemoryVersion(memory: unknown): boolean | undefined;
export declare function isMemoryV2Enabled(memory: unknown): boolean;
