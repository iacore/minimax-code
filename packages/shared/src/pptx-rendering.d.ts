export declare const PPTX_PREVIEW_LIMITS_SCHEMA_V1: 'mavis.pptx_preview_limits.v1';
export declare const PPTX_PREVIEW_LIMITS_VERSION_V1: 'pptx-preview-limits.v1';
export declare function isPptxStoredMediaEntryV1(partUri: string, compressionMethod: number): boolean;
export interface PptxPreviewLimitsV1 {
  readonly maxInputBytes: number;
  readonly maxEntries: number;
  readonly maxEntryUncompressedBytes: number;
  readonly maxStoredMediaEntryBytes: number;
  readonly maxTotalUncompressedBytes: number;
  readonly maxMediaBytes: number;
  readonly maxConcurrentEntryReads: number;
  readonly maxSlideNodes: number;
  readonly maxPartXmlElements: number;
  readonly maxImportXmlElements: number;
  readonly maxImportBatchRows: number;
  readonly maxDeckDiagnostics: number;
  readonly maxSlideDiagnostics: number;
  readonly maxDiagnosticAnchorsPerGroup: number;
  readonly maxDiagnosticDetailStringChars: number;
  readonly maxStageTraceEvents: number;
  readonly workerStartupTimeoutMs: number;
  readonly preflightTimeoutMs: number;
  readonly documentBuildTimeoutMs: number;
  readonly renderRequestTimeoutMs: number;
  readonly domOpenTimeoutMs: number;
  readonly nativeConversionTimeoutMs: number;
  readonly maxArtifactBytes: number;
}
export declare const PPTX_PREVIEW_LIMITS_V1: PptxPreviewLimitsV1;
