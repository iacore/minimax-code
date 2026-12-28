import { describe, expect, it } from 'vitest';

import {
  createInMemoryTuiTaskLog,
  TuiTaskStore,
  type TuiTaskLogIo,
} from '../../../../src/tui/tasks/store.js';

describe('TuiTaskStore', () => {
  it('allocates numeric ids from 1 and never reuses one', () => {
    const store = new TuiTaskStore({ io: createInMemoryTuiTaskLog() });
    expect(store.add('first')?.id).toBe(1);
    expect(store.add('second')?.id).toBe(2);
    expect(store.add('third')?.id).toBe(3);
    expect(store.remove(3)?.id).toBe(3);
    expect(store.add('fourth')?.id).toBe(4);
    expect(store.add('')?.id).toBeUndefined();
    expect(store.list().map((task) => [task.id, task.content])).toEqual([
      [1, 'first'],
      [2, 'second'],
      [4, 'fourth'],
    ]);
  });

  it('pauses and resumes static tasks only', () => {
    const store = new TuiTaskStore({ io: createInMemoryTuiTaskLog() });
    const task = store.add('pause me')!;
    expect(store.pause(task.id)?.status).toBe('paused');
    expect(store.pause(task.id)).toBeUndefined();
    expect(store.resume(task.id)?.status).toBe('static');
    const running = store.run(task.id)!;
    expect(running.status).toBe('running');
    expect(store.pause(running.id)).toBeUndefined();
    expect(store.complete(running.id)?.status).toBe('completed');
    expect(store.run(running.id)).toBeUndefined();
  });

  it('pops the newest task first', () => {
    const store = new TuiTaskStore({ io: createInMemoryTuiTaskLog() });
    store.add('one');
    store.add('two');
    expect(store.popLatest()?.content).toBe('two');
    expect(store.popLatest()?.content).toBe('one');
    expect(store.popLatest()).toBeUndefined();
  });

  it('replays the JSONL log into the same state and ignores malformed lines', () => {
    const log = createInMemoryTuiTaskLog();
    const store = new TuiTaskStore({ io: log });
    const first = store.add('first')!;
    store.add('second');
    store.pause(first.id);
    store.remove(2);

    const replayed = new TuiTaskStore({ io: log });
    const expected = replayed.list();
    const lines = [...log.readLog()];
    expect(expected).toEqual(store.list());
    expect(replayed.add('third')?.id).toBe(3);

    const noisy: TuiTaskLogIo = {
      readLog: () => ['not json', '{"op":"add"}', ...lines],
      appendLog: () => undefined,
    };
    const tolerant = new TuiTaskStore({ io: noisy });
    expect(tolerant.list()).toEqual(expected);
    expect(tolerant.add('after noisy')?.id).toBe(3);
  });

  it('keeps ids consumed across a restart that removed every task', () => {
    const log = createInMemoryTuiTaskLog();
    const first = new TuiTaskStore({ io: log });
    first.add('kept');
    first.add('removed');
    first.remove(2);
    const second = new TuiTaskStore({ io: log });
    expect(second.add('next')?.id).toBe(3);
  });

  it('observes log entries appended by another writer such as the agent', () => {
    const log = createInMemoryTuiTaskLog();
    const tui = new TuiTaskStore({ io: log });
    const first = tui.add('first')!;
    const agent = new TuiTaskStore({ io: log });
    agent.pause(first.id);
    expect(tui.list().map((task) => task.status)).toEqual(['paused']);
    expect(tui.hasNonPaused()).toBe(false);
    agent.resume(first.id);
    expect(tui.hasNonPaused()).toBe(true);
    expect(tui.add('second')?.id).toBe(2);
  });
});

