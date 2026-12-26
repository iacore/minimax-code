import type { PiMessageIdAllocator } from './pi-turn-runner.js';
import type { PiTurnRunnerLogger } from './types.js';

export declare const noopLogger: Required<PiTurnRunnerLogger>;
export declare const defaultNowMs: () => number;
export declare const LLM_REQUEST_TIMEOUT_MS: number;
export declare const LLM_FIRST_EVENT_TIMEOUT_MS: number;
export declare const LLM_STREAM_IDLE_TIMEOUT_MS: number;
export declare const LLM_FIRST_EVENT_TIMEOUT_ENV: 'MCODE_LLM_FIRST_EVENT_TIMEOUT_MS';
export declare const LLM_STREAM_IDLE_TIMEOUT_ENV: 'MCODE_LLM_STREAM_IDLE_TIMEOUT_MS';
export declare const defaultMessageIdAllocator: PiMessageIdAllocator;
