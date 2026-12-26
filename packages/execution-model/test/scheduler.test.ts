import { expect, test } from 'vitest';
import { Effect, Exit } from 'effect';
import { scheduleAll } from '../src/scheduler.civet';

test('admits independent actions without waiting on earlier ones', async () => {
  const order: string[] = [];
  const outcomes = await Effect.runPromise(scheduleAll([
    {
      id: 'slow',
      needs: [],
      run: () => Effect.delay(Effect.sync(() => order.push('slow')), '100 millis'),
    },
    {
      id: 'fast',
      needs: [],
      run: () =>
        Effect.sync(() => {
          order.push('fast');
          return 'fast';
        }),
    },
    { id: 'after', needs: ['fast'], run: (deps) => Effect.sync(() => deps.fast) },
  ]));
  expect(order).toEqual(['fast', 'slow']);
  const after = outcomes.find((outcome) => outcome.id === 'after');
  expect(Exit.isSuccess(after?.exit ?? Exit.fail('missing'))).toBe(true);
});
