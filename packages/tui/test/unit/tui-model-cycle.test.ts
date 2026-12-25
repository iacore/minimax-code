import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getTuiModelCyclePath,
  nextTuiModelCycleEntry,
  parseTuiModelCycleEntry,
  readTuiModelCycle,
} from '../../src/host/tui-model-cycle.js';

const directories: string[] = [];

async function dataDirWith(content?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'tui-model-cycle-'));
  directories.push(root);
  if (content !== undefined) {
    await mkdir(path.join(root, 'tui'), { recursive: true });
    await writeFile(getTuiModelCyclePath(root), content, 'utf8');
  }
  return root;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('TUI model cycle list', () => {
  it('reads an ordered, de-duplicated list of <providerId>/<modelId> entries', async () => {
    const root = await dataDirWith(
      JSON.stringify([
        'custom_provider:relay/auto',
        'custom_provider:relay/accounts/vendor/routers/fast',
        'custom_provider:relay/auto',
      ]),
    );
    expect(readTuiModelCycle(root)).toEqual({
      path: getTuiModelCyclePath(root),
      models: ['custom_provider:relay/auto', 'custom_provider:relay/accounts/vendor/routers/fast'],
    });
  });

  it('returns an empty list when the file is missing', async () => {
    const root = await dataDirWith();
    expect(readTuiModelCycle(root)).toEqual({
      path: getTuiModelCyclePath(root),
      models: [],
    });
  });

  it.each([
    ['not json', '{'],
    ['not an array', '{"models":["a/b"]}'],
    ['blank entry', '["  "]'],
    ['missing model id', '["provider/"]'],
    ['missing provider id', '["/model"]'],
    ['entry without slash', '["model"]'],
  ])('fails closed with a diagnostic for %s', async (_label, content) => {
    const root = await dataDirWith(content);
    const result = readTuiModelCycle(root);
    expect(result.models).toEqual([]);
    expect(result.error).toBeTruthy();
  });

  it('splits at the first slash so model ids may contain slashes', () => {
    expect(parseTuiModelCycleEntry('custom_provider:relay/accounts/vendor/models/auto')).toEqual({
      providerId: 'custom_provider:relay',
      modelId: 'accounts/vendor/models/auto',
      key: 'custom_provider:relay/accounts/vendor/models/auto',
    });
  });

  it('cycles forward and wraps, starting at the first entry for an unlisted model', () => {
    const models = ['provider/auto', 'provider/fast'];
    expect(nextTuiModelCycleEntry(models, 'provider/auto')).toEqual({
      entry: 'provider/fast',
      index: 1,
    });
    expect(nextTuiModelCycleEntry(models, 'provider/fast')).toEqual({
      entry: 'provider/auto',
      index: 0,
    });
    expect(nextTuiModelCycleEntry(models, 'provider/other')).toEqual({
      entry: 'provider/auto',
      index: 0,
    });
    expect(nextTuiModelCycleEntry(models, undefined)).toEqual({
      entry: 'provider/auto',
      index: 0,
    });
    expect(nextTuiModelCycleEntry([], 'provider/auto')).toBeUndefined();
  });
});
