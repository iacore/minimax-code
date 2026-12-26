export interface WindowsFileSystemRetryOptions {
  platform?: NodeJS.Platform;
  retries?: number;
  retryDelayMs?: number;
  wait?(delayMs: number): void;
}
export declare function retryWindowsFileSystemOperation<T>(operation: () => T, options?: WindowsFileSystemRetryOptions): T;
export declare function isRetryableWindowsFileError(error: unknown, platform?: NodeJS.Platform): boolean;
