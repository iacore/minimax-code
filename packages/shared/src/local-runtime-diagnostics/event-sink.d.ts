import type { ObservabilityError, ObservabilityLogger, ObservabilityLoggerOptions } from './types.js';
export declare const NOOP_OBSERVABILITY_LOGGER: ObservabilityLogger;
export declare function serializeObservabilityError(error: unknown): ObservabilityError;
export declare function createObservabilityEventSink(options: ObservabilityLoggerOptions): ObservabilityLogger;
