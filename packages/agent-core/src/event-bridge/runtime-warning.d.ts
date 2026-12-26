import type { StreamRespEvent } from '../protocol/runtime-event.js';

export declare const RUNTIME_WARNING_EVENT_TYPE: 'runtime.warning';

export interface RuntimeWarningEventInput {
  readonly sessionId: string;
  readonly turnId: string;
  readonly eventId: string;
  readonly runtimeSeq: number;
  readonly message: string;
  readonly source: string;
  readonly category?: string;
  readonly code?: string;
  readonly pluginName?: string;
  readonly hookEvent?: string;
  readonly terminalSequence?: string;
  readonly nowMs?: number;
}

export declare function buildRuntimeWarningEvent(input: RuntimeWarningEventInput): StreamRespEvent;
