import type { ProgrammaticToolResult, ToolResult } from './types.js';

export declare function attachProgrammaticErrorRaw(error: unknown, raw: unknown): boolean;
export declare function readProgrammaticErrorRaw(error: unknown): unknown;
export declare function attachProgrammaticErrorData(
  error: unknown,
  data: Readonly<Record<string, unknown>>,
): boolean;
export declare function readProgrammaticErrorData(
  error: unknown,
): Readonly<Record<string, unknown>> | undefined;
export declare function withProgrammaticResult(
  result: ToolResult,
  programmatic: ProgrammaticToolResult,
): ToolResult;
export type ProgrammaticImageEncoding =
  | {
      readonly mimeType: string;
      readonly width: number;
      readonly height: number;
      readonly originalWidth: number;
      readonly originalHeight: number;
    }
  | { readonly mimeType: string; readonly omittedReason: 'processor_unavailable' };
export declare function recordImageEncodedContent(
  source: readonly unknown[],
  output: readonly unknown[],
  images: readonly ProgrammaticImageEncoding[],
): void;
export declare function readImageEncodedContent(
  finalContent: unknown,
  ownContentJson: string | undefined,
): readonly ProgrammaticImageEncoding[] | undefined;
