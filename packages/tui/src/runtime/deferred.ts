
import type { TuiRuntime } from './port.js';
import { sequentialHex32 } from '@mavis/shared/sequential-id';

const ASYNC_GENERATOR_METHODS = new Set([
  'sendMessage',
  'watchEvents',
  'watchSessionTurn',
  'watchSessionUsageCommits',
]);

/** Lets the product shell or ACP stdio handshake start while calls wait for the Runtime. */
export function createDeferredTuiRuntime<TRuntime extends object = TuiRuntime>(
  runtimePromise: Promise<TRuntime>,
): TRuntime {
  let resolvedRuntime: TRuntime | undefined;
  void runtimePromise.then(
    (runtime) => {
      resolvedRuntime = runtime;
    },
    () => undefined,
  );

  return new Proxy({} as TRuntime, {
    get(_target, property) {
      if (property === 'then') return undefined;
      if (property === 'newSessionId') {
        return () => {
          if (resolvedRuntime) {
            const fn = Reflect.get(resolvedRuntime, 'newSessionId') as (() => string) | undefined;
            if (typeof fn === 'function') return fn.call(resolvedRuntime);
          }
          return `mvs_${sequentialHex32().replace(/-/g, '')}`;
        };
      }
      if (typeof property !== 'string') return undefined;
      if (ASYNC_GENERATOR_METHODS.has(property)) {
        return (...args: unknown[]) => forwardAsyncGenerator(runtimePromise, property, args);
      }
      return async (...args: unknown[]) => {
        const runtime = await runtimePromise;
        const member = Reflect.get(runtime, property) as unknown;
        if (typeof member !== 'function') return member;
        return Reflect.apply(member, runtime, args) as unknown;
      };
    },
  });
}

async function* forwardAsyncGenerator(
  runtimePromise: Promise<object>,
  property: string,
  args: unknown[],
): AsyncGenerator<unknown> {
  const runtime = await runtimePromise;
  const member = Reflect.get(runtime, property) as unknown;
  if (typeof member !== 'function') return;
  const stream = Reflect.apply(member, runtime, args) as AsyncGenerator<unknown>;
  yield* stream;
}
