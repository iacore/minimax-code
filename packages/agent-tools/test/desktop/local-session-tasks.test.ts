import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LocalSessionTasksTool } from '../../src/desktop/local-session-tasks.js';
import type { LocalRuntimeToolContext } from '../../src/desktop/types.js';

const tempDirs: string[] = [];

async function tempDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mcode-session-tasks-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function payload(result: { text: string }): Record<string, unknown> {
  return JSON.parse(result.text) as Record<string, unknown>;
}

describe('LocalSessionTasksTool', () => {
  it('edits the session tasks.jsonl lifecycle and returns the current list', async () => {
    const dataDir = await tempDataDir();
    const ctx: LocalRuntimeToolContext = { sessionId: 'session-1', turnId: 'turn-1', dataDir };
    const tool = new LocalSessionTasksTool();

    const added = await tool.execute(ctx, { action: 'add', content: '  first task  ' });
    expect(added.isError).toBeFalsy();
    expect(payload(added)).toMatchObject({
      ok: true,
      action: 'add',
      task: { id: 1, content: 'first task', status: 'static' },
      total: 1,
    });

    const addedSecond = payload(await tool.execute(ctx, { action: 'add', content: 'second task' }));
    expect(addedSecond['task']).toMatchObject({ id: 2, status: 'static' });

    expect(
      payload(await tool.execute(ctx, { action: 'update', id: 1, content: 'renamed' }))['task'],
    ).toMatchObject({ id: 1, content: 'renamed' });
    expect(payload(await tool.execute(ctx, { action: 'pause', id: 1 }))['task']).toMatchObject({
      status: 'paused',
    });
    expect(payload(await tool.execute(ctx, { action: 'resume', id: 1 }))['task']).toMatchObject({
      status: 'static',
    });
    expect(payload(await tool.execute(ctx, { action: 'run', id: 1 }))['task']).toMatchObject({
      status: 'running',
    });
    expect(payload(await tool.execute(ctx, { action: 'complete', id: 1 }))['task']).toMatchObject({
      status: 'completed',
    });
    expect(payload(await tool.execute(ctx, { action: 'reopen', id: 1 }))['task']).toMatchObject({
      status: 'static',
    });
    expect(
      payload(await tool.execute(ctx, { action: 'remove', id: 1 }))['tasks'],
    ).toEqual([{ id: 2, content: 'second task', status: 'static' }]);
    const list = await tool.execute(ctx, { action: 'list' });
    expect(payload(list)['tasks']).toEqual([
      { id: 2, content: 'second task', status: 'static' },
    ]);

    const log = await readFile(join(dataDir, 'session-1', 'tasks.jsonl'), 'utf8');
    expect(log.trim().split('\n').map((line) => JSON.parse(line)['op'])).toEqual([
      'add',
      'add',
      'update',
      'pause',
      'resume',
      'run',
      'complete',
      'reopen',
      'remove',
    ]);
    // Ids are never reused after removal.
    expect(
      payload(await tool.execute(ctx, { action: 'add', content: 'third task' }))['task'],
    ).toMatchObject({ id: 3 });
  });

  it('rejects invalid transitions and missing ids without changing the log', async () => {
    const dataDir = await tempDataDir();
    const ctx: LocalRuntimeToolContext = { sessionId: 'session-1', turnId: 'turn-1', dataDir };
    const tool = new LocalSessionTasksTool();
    await tool.execute(ctx, { action: 'add', content: 'first' });

    const missingId = await tool.execute(ctx, { action: 'complete' });
    expect(missingId.isError).toBe(true);
    expect(payload(missingId)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });

    const missingTask = await tool.execute(ctx, { action: 'complete', id: 9 });
    expect(missingTask.isError).toBe(true);
    expect(payload(missingTask)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    const badPause = await tool.execute(ctx, { action: 'run', id: 1 });
    expect(payload(badPause)['ok']).toBe(true);
    const secondPause = await tool.execute(ctx, { action: 'pause', id: 1 });
    expect(secondPause.isError).toBe(true);
    expect(payload(secondPause)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });

    const log = await readFile(join(dataDir, 'session-1', 'tasks.jsonl'), 'utf8');
    expect(log.trim().split('\n')).toHaveLength(2);
  });

  it('reports an unavailable log when the host has no data directory', async () => {
    const tool = new LocalSessionTasksTool();
    const result = await tool.execute(
      { sessionId: 'session-1', turnId: 'turn-1' },
      { action: 'list' },
    );
    expect(result.isError).toBe(true);
    expect(payload(result)).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });
});
