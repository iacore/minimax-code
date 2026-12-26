import type {
  PiBeforeLlmCallHook,
  PiBeforeLlmCallHookDecision,
  PiBeforeLlmCallHookInput,
} from '@mavis/agent-core/pi-turn-runner';

import type { ContextManagerCheckpointOptions, ContextManagerOptions } from './types.js';

export declare class ContextManager {
  readonly beforeLlmCall: PiBeforeLlmCallHook;

  constructor(options?: ContextManagerOptions);

  checkpoint(
    input: PiBeforeLlmCallHookInput,
    options?: ContextManagerCheckpointOptions,
  ): Promise<PiBeforeLlmCallHookDecision>;
}
