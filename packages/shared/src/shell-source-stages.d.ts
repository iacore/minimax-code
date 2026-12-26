export declare function shellSourceStages(
  command: string,
  initialDirectory: string | undefined,
  resolve: (path: string, directory: string | undefined) => string | undefined,
): Array<{ command: string; directory: string | undefined }>;
