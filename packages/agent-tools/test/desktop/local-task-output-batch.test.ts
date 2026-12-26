/**
 * task_output task_ids: batch waiting until every listed task is terminal,
 * per-task status and output byte counts, and the batch wait_ms default.
 */

import { describe, expect, it } from 'vitest';

import type { BackgroundTask } from '@mavis/background-task';

import { LocalTaskOutputTool } from '../../src/desktop/local-task-control.js';
import type { LocalRuntimeToolContext, LocalTaskControlAdapter } from '../../src/desktop/types.js';

const CTX: LocalRuntimeToolContext = {
  sessionId: 'sess-1',
  turnId: 'turn-1',
  toolCallId: 'call-1',
  agentName: 'mavis',
};

function makeTask(id: string, status: BackgroundTask['status'], outputBytes?: number): BackgroundTask {
  return {
    taskId: id,
    kind: 'bash',
    status,
    ownerSessionId: CTX.sessionId,
    createdAt: 1,
    updatedAt: 1,
    ...(outputBytes !== undefined ? { metadata: { outputBytes } } : {}),
  };
}

class FakeAdapter implements LocalTaskControlAdapter {
  private readonly tasks = new Map<string, BackgroundTask>();
  private readonly gets = new Map<string, number>();

  constructor(tasks: readonly BackgroundTask[]) {
    for (const task of tasks) this.tasks.set(task.taskId, task);
  }

  async get(_ctx: LocalRuntimeToolContext, taskId: string): Promise<BackgroundTask | undefined> {
    const task = this.tasks.get(taskId);
    if (!task) return undefined;
    const count = (this.gets.get(taskId) ?? 0) + 1;
    this.gets.set(taskId, count);
    // The second poll sees the task settled, so the batch wait ends.
    if (count >= 2 && task.status === 'running') return { ...task, status: 'succeeded' };
    return task;
  }

  async list(): Promise<{ items: BackgroundTask[] }> {
    return { items: [...this.tasks.values()] };
  }

  async readOutput(): Promise<{ content: string }> {
    return { content: '' };
  }

  async stop(): Promise<BackgroundTask | undefined> {
    return undefined;
  }
}

function run(adapter: LocalTaskControlAdapter, input: Record<string, unknown>) {
  return new LocalTaskOutputTool(adapter).execute(CTX, input as never);
}

describe('task_output task_ids', () => {
  it('waits until every listed task is terminal and reports status and output bytes', async () => {
    const adapter = new FakeAdapter([
      makeTask('a', 'running', 120),
      makeTask('b', 'running', 4096),
    ]);
    const result = await run(adapter, { task_ids: ['a', 'b'], wait_ms: 5_000 });
    expect(result.isError).not.toBe(true);
    const tasks = (result.details as { tasks: Array<Record<string, unknown>> }).tasks;
    expect(tasks).toEqual([
      { task_id: 'a', kind: 'bash', status: 'succeeded', output_bytes: 120 },
      { task_id: 'b', kind: 'bash', status: 'succeeded', output_bytes: 4096 },
    ]);
    expect(result.text).toContain('task_id="a"');
    expect(result.text).toContain('output_bytes="4096"');
  });

  it('returns immediately when every task is already terminal, with the batch wait default', async () => {
    const adapter = new FakeAdapter([makeTask('a', 'succeeded', 1)]);
    const started = Date.now();
    const result = await run(adapter, { task_ids: ['a'] });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(result.details).toMatchObject({ effective_wait_ms: 30_000, timed_out: false });
  });

  it('caps wait_ms at 30000 and reports a timed-out batch', async () => {
    const clamped = await run(new FakeAdapter([makeTask('a', 'succeeded')]), {
      task_ids: ['a'],
      wait_ms: 60_000,
    });
    expect(clamped.details).toMatchObject({ effective_wait_ms: 30_000, wait_ms_clamped: true });

    const timedOut = await run(new FakeAdapter([makeTask('a', 'stopping')]), {
      task_ids: ['a'],
      wait_ms: 50,
    });
    expect(timedOut.details).toMatchObject({ effective_wait_ms: 50, timed_out: true });
  });

  it('reports missing tasks as not_found', async () => {
    const result = await run(new FakeAdapter([makeTask('a', 'succeeded')]), {
      task_ids: ['a', 'missing'],
    });
    const tasks = (result.details as { tasks: Array<Record<string, unknown>> }).tasks;
    expect(tasks[1]).toEqual({ task_id: 'missing', status: 'not_found' });
  });

  it('requires task_id or task_ids', async () => {
    const result = await run(new FakeAdapter([]), {});
    expect(result.isError).toBe(true);
    expect(result.details).toMatchObject({ error: 'TASK_ARGUMENT_MISSING' });
  });

  it('keeps the single-task read path', async () => {
    const result = await run(new FakeAdapter([makeTask('a', 'succeeded')]), {
      task_id: 'a',
      wait_ms: 0,
    });
    expect(result.isError).not.toBe(true);
    expect(result.details).toMatchObject({ task_id: 'a', status: 'succeeded' });
    expect(result.text).toContain('<task_output status="succeeded">');
  });
});
