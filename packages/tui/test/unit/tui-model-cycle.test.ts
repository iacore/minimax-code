import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getTuiModelCyclePath,
  nextTuiModelCycleEntry,
  parseTuiModelCycleEntry,
  readTuiModelCycle,
  resolveTuiModelCycleArgument,
  resolveTuiModelCycleRole,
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
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('TUI model cycle list', () => {
  it('reads an ordered, de-duplicated array of <providerId>/<modelId> entries', async () => {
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
      roles: {},
    });
  });

  it('reads named roles in insertion order and cycles their entries', async () => {
    const root = await dataDirWith(
      JSON.stringify({
        default: 'custom_provider:relay/auto',
        fast: 'custom_provider:relay/accounts/vendor/routers/fast',
      }),
    );
    expect(readTuiModelCycle(root)).toEqual({
      path: getTuiModelCyclePath(root),
      models: ['custom_provider:relay/auto', 'custom_provider:relay/accounts/vendor/routers/fast'],
      roles: {
        default: 'custom_provider:relay/auto',
        fast: 'custom_provider:relay/accounts/vendor/routers/fast',
      },
    });
  });

  it('returns an empty list when the file is missing', async () => {
    const root = await dataDirWith();
    expect(readTuiModelCycle(root)).toEqual({
      path: getTuiModelCyclePath(root),
      models: [],
      roles: {},
    });
  });

  it.each([
    ['not json', '{'],
    ['not an array or object', '"provider/model"'],
    ['blank entry', '["  "]'],
    ['missing model id', '["provider/"]'],
    ['missing provider id', '["/model"]'],
    ['entry without slash', '["model"]'],
    ['role value without slash', '{"fast":"model"}'],
    ['role name with slash', '{"a/b":"provider/model"}'],
    ['blank role name', '{"  ":"provider/model"}'],
  ])('fails closed with a diagnostic for %s', async (_label, content) => {
    const root = await dataDirWith(content);
    const result = readTuiModelCycle(root);
    expect(result.models).toEqual([]);
    expect(result.roles).toEqual({});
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

  it('resolves role names for CLI arguments and leaves provider/model values alone', async () => {
    const root = await dataDirWith(
      JSON.stringify({
        default: 'custom_provider:relay/auto',
        fast: 'custom_provider:relay/accounts/vendor/routers/fast',
      }),
    );
    const list = readTuiModelCycle(root);
    expect(resolveTuiModelCycleRole('fast', list)).toEqual({
      role: 'fast',
      key: 'custom_provider:relay/accounts/vendor/routers/fast',
    });
    expect(resolveTuiModelCycleRole('FAST', list)?.role).toBe('fast');
    expect(resolveTuiModelCycleRole('provider/model', list)).toBeUndefined();
    expect(resolveTuiModelCycleRole('missing', list)).toBeUndefined();

    expect(resolveTuiModelCycleArgument('fast', root)).toBe(
      'custom_provider:relay/accounts/vendor/routers/fast',
    );
    expect(resolveTuiModelCycleArgument('default', root)).toBe('custom_provider:relay/auto');
    expect(resolveTuiModelCycleArgument('provider/model', root)).toBe('provider/model');
    expect(() => resolveTuiModelCycleArgument('missing', root)).toThrow(
      /"missing" is not a model-cycle role .* Available roles: default, fast\./u,
    );
  });

  it('rejects role names when the list is missing or has only positional entries', async () => {
    const missing = await dataDirWith();
    expect(() => resolveTuiModelCycleArgument('fast', missing)).toThrow(
      /is not a model-cycle role/u,
    );
    const positional = await dataDirWith(JSON.stringify(['provider/auto']));
    expect(() => resolveTuiModelCycleArgument('fast', positional)).toThrow(
      /is not a model-cycle role/u,
    );
  });
});
