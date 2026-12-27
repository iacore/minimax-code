import { Effect } from 'effect';

import type { ToolResult, ToolUserSteering } from './types.js';

/** Tool result returned when user steering interrupts an interruptOnSteer tool. */
export function steeredToolResult(toolName: string): ToolResult {
  const text =
    'The user sent a new message while this tool was running; the tool call was interrupted.';
  return {
    tool_name: toolName,
    text,
    content: [{ type: 'text', text }],
    isError: true,
    details: { steerInterrupted: true },
  };
}

/**
 * Defense layer: never await a steerable tool past pending user steering.
 * Aborting the tool signal is cooperative; this race settles immediately with
 * the interrupted result even when the tool ignores its AbortSignal, so a
 * running tool can never block the next assistant turn. The abandoned work
 * continues detached and its late rejection is swallowed.
 */
export function raceToolAgainstSteering<T>(
  work: Promise<T>,
  steering: Pick<ToolUserSteering, 'pending' | 'changed'> | undefined,
  onInterrupted: () => T,
): Promise<T> {
  if (!steering) return work;
  const workEffect = Effect.tryPromise({
    try: () => work,
    catch: (error) => error,
  });
  const steerEffect = Effect.callback<T>((resume, signal) => {
    let watched: AbortSignal | undefined;
    const cleanup = () => {
      watched?.removeEventListener('abort', onAbort);
      watched = undefined;
    };
    const finish = (value: T) => {
      cleanup();
      signal.removeEventListener('abort', cleanup);
      resume(Effect.succeed(value));
    };
    const check = (): boolean => {
      if (!steering.pending()) return false;
      finish(onInterrupted());
      return true;
    };
    const onAbort = () => {
      watched = undefined;
      if (signal.aborted) return;
      if (check()) return;
      watch();
    };
    const watch = () => {
      if (signal.aborted) return;
      // Read the current wake signal before checking: a steer admitted in
      // between replaces the controller and aborts the old one, so a listener
      // attached to the new signal would never see that wake.
      const wake = steering.changed();
      watched = wake;
      if (check()) return;
      if (!wake || wake.aborted) return;
      wake.addEventListener('abort', onAbort, { once: true });
      // A steer admitted between the check and the subscription already
      // aborted/replaced the signal; check again so it cannot be missed.
      if (check()) return;
    };
    signal.addEventListener('abort', cleanup, { once: true });
    watch();
    return Effect.sync(() => {
      cleanup();
      signal.removeEventListener('abort', cleanup);
    });
  });
  return Effect.runPromise(Effect.raceFirst(workEffect, steerEffect));
}
