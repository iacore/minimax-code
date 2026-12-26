export declare const NESTED_RUNTIME_DELETE_GUARD_ENV: '__MAVIS_PARENT_DELETE_GUARD';
export declare const NESTED_RUNTIME_DELETE_GUARD_ERROR_CODE: 'NESTED_RUNTIME_DELETE_GUARD';
export declare class NestedRuntimeUnsupportedError extends Error {
  readonly code: 'NESTED_RUNTIME_DELETE_GUARD';
  constructor(locale?: string | null);
}
export declare function nestedRuntimeGuardEnv(): Record<string, string>;
export declare function assertNestedRuntimeAllowed(env?: NodeJS.ProcessEnv, locale?: string | null | undefined): void;
