import { describe, expect, it } from 'vitest';

import { raceToolAgainstSteering, steeredToolResult } from '../../../src/tools/steer-race.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('steer race defense', () => {
  it('11. returns the interrupted result immediately when steering is already pending', async () => {
    const work = deferred<string>();
    const result = await raceToolAgainstSteering(
      work.promise,
      { pending: () => true, changed: () => new AbortController().signal },
      () => steeredToolResult('run_code'),
    );
    expect(result.isError).toBe(true);
    expect(result.details).toEqual({ steerInterrupted: true });
    work.resolve('late');
  });

  it('12. returns the tool result normally when no steering is pending', async () => {
    const work = deferred<string>();
    const raced = raceToolAgainstSteering(
      work.promise,
      { pending: () => false, changed: () => new AbortController().signal },
      () => 'interrupted',
    );
    work.resolve('done');
    await expect(raced).resolves.toBe('done');
  });

  it('propagates the tool failure when work fails first', async () => {
    const work = deferred<string>();
    const raced = raceToolAgainstSteering(
      work.promise,
      { pending: () => false, changed: () => new AbortController().signal },
      () => 'interrupted',
    );
    work.reject(new Error('boom'));
    await expect(raced).rejects.toThrow('boom');
  });

  it('13. interrupts on a steering wake even if the tool ignores its abort signal', async () => {
    const wake = new AbortController();
    let pending = false;
    const work = deferred<string>();
    const raced = raceToolAgainstSteering(
      work.promise,
      { pending: () => pending, changed: () => wake.signal },
      () => 'interrupted',
    );
    pending = true;
    wake.abort();
    await expect(raced).resolves.toBe('interrupted');
    // The abandoned tool may still settle later; it must not throw unhandled.
    work.reject(new Error('late failure'));
  });
});
