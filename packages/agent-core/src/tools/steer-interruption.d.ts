import type { ToolUserSteering } from './types.js';

export declare function isToolSteerInterruption(signal: AbortSignal | undefined): boolean;

export declare function steerInterruptibleSignal(
  signal: AbortSignal | undefined,
  steering: ToolUserSteering,
  until: AbortSignal,
): AbortSignal;
