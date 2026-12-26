export declare const LOCAL_RESOURCE_ERROR_KINDS: readonly [
  'local_disk_full',
  'local_fd_exhausted',
  'local_out_of_memory',
];
export type LocalResourceErrorKind = (typeof LOCAL_RESOURCE_ERROR_KINDS)[number];
export declare function isLocalResourceErrorKind(value: string): value is LocalResourceErrorKind;
export declare function classifyLocalResourceError(error: unknown): LocalResourceErrorKind | undefined;
