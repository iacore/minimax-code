import type { ObservabilityEvent, ObservabilitySink } from './types.js';
export interface JsonlFileObservabilitySinkOptions {
  dir: () => string;
  dateStamp?: (epochMs: number) => string;
  filePrefix?: string;
  maxFileBytes?: number;
  nowMs?: () => number;
  onWriteError?: (err: Error) => void;
}
export declare class JsonlFileObservabilitySink implements ObservabilitySink {
  constructor(options: JsonlFileObservabilitySinkOptions);
  emit(event: ObservabilityEvent): void;
}
