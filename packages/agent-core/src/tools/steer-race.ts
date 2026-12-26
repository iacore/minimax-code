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
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let watched: AbortSignal | undefined;
    const cleanup = () => {
      watched?.removeEventListener('abort', onWake);
      watched = undefined;
    };
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const check = (): boolean => {
      if (!steering.pending()) return false;
      finish(onInterrupted());
      return true;
    };
    const onWake = () => {
      watched = undefined;
      if (settled) return;
      if (check()) return;
      watch();
    };
    const watch = () => {
      if (settled) return;
      const signal = steering.changed();
      if (!signal || signal.aborted) return;
      watched = signal;
      signal.addEventListener('abort', onWake, { once: true });
    };
    if (!check()) watch();
    work.then(finish, fail);
  });
}
