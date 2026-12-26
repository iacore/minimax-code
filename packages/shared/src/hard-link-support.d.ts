/** Stable machine-readable reason for product and CLI presentation layers. */
export declare const HARD_LINK_UNSUPPORTED_ERROR_CODE: 'HARD_LINK_UNSUPPORTED';
export declare class HardLinkUnsupportedError extends Error {
  readonly code: 'HARD_LINK_UNSUPPORTED';
  readonly directoryPath: string;
  readonly linkErrorCode: string | undefined;
  constructor(directoryPath: string, cause: unknown);
}
export declare function isHardLinkUnsupportedError(error: unknown): error is HardLinkUnsupportedError;
