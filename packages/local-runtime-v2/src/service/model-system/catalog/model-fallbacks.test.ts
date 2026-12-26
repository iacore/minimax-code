import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProcessLocalApplication } from '../../../application/session/process-local-application.js';
import { DatabaseClient } from '../../../infra/db/client.js';
import { initializeDatabase } from '../../../infra/db/initialize.js';
import { readPreferenceValue, upsertPreferenceValue } from '../../../infra/db/preference-values.js';
import type { ModelProviderModelEntry } from '../contracts.js';
import {
  annotateModelFallbacks,
  ModelFallbacksPreference,
  type ModelFallbackRef,
} from './model-fallbacks.js';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function openDatabase() {
  const dataDir = await mkdtemp(join(tmpdir(), 'model-fallbacks-'));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  const database = new DatabaseClient({ dataDir });
  cleanup.push(() => database.close());
  await initializeDatabase({ database, dataDir });
  return database;
}

const m3 = { providerId: 'minimax', modelId: 'MiniMax-M3' };
const kimi = { providerId: 'kimi', modelId: 'kimi-k3' };
const deepseek = { providerId: 'deepseek', modelId: 'deepseek-v4-pro' };

describe('ModelFallbacksPreference', () => {
  it('appends new entries last and survives a reopen', async () => {
    const database = await openDatabase();
    const fallbacks = new ModelFallbacksPreference(database.db);
    expect(fallbacks.list()).toEqual([]);
    fallbacks.set({ ...kimi, fallback: true });
    fallbacks.set({ ...m3, fallback: true });
    fallbacks.set({ ...kimi, fallback: true }); // idempotent, keeps position
    expect(fallbacks.list()).toEqual([kimi, m3]);
    fallbacks.set({ ...kimi, fallback: false });
    expect(new ModelFallbacksPreference(database.db).list()).toEqual([m3]);
  });

  it('reads the legacy favorites key until the fallback key is written', async () => {
    const database = await openDatabase();
    upsertPreferenceValue(database.db, 'model-favorites', [deepseek, kimi]);
    const fallbacks = new ModelFallbacksPreference(database.db);
    expect(fallbacks.list()).toEqual([deepseek, kimi]);
    fallbacks.set({ ...m3, fallback: true });
    expect(readPreferenceValue(database.db, 'model-fallbacks')).toEqual([deepseek, kimi, m3]);
    // An empty fallback key is authoritative instead of falling back again.
    upsertPreferenceValue(database.db, 'model-fallbacks', []);
    expect(fallbacks.list()).toEqual([]);
  });

  it('degrades malformed stored values instead of throwing', async () => {
    const database = await openDatabase();
    const fallbacks = new ModelFallbacksPreference(database.db);
    upsertPreferenceValue(database.db, 'model-fallbacks', { not: 'a list' });
    expect(fallbacks.list()).toEqual([]);
    upsertPreferenceValue(database.db, 'model-fallbacks', [
      'minimax/MiniMax-M3',
      { providerId: 'kimi' },
      { providerId: ' kimi ', modelId: ' kimi-k3 ' },
      { ...kimi },
      null,
    ]);
    expect(fallbacks.list()).toEqual([kimi]);
    // An empty id is ignored rather than stored.
    expect(fallbacks.set({ providerId: '', modelId: 'x', fallback: true })).toEqual([kimi]);
  });

  it('keeps stale entries until a write prunes them against the catalog', async () => {
    const database = await openDatabase();
    const fallbacks = new ModelFallbacksPreference(database.db);
    fallbacks.set({ ...deepseek, fallback: true });
    fallbacks.set({ ...kimi, fallback: true });
    // deepseek left the catalog: reading keeps it, the next write drops it.
    expect(fallbacks.list()).toEqual([deepseek, kimi]);
    fallbacks.set({ ...m3, fallback: true }, [m3, kimi]);
    expect(fallbacks.list()).toEqual([kimi, m3]);
  });

  it('reorders stored entries and keeps unlisted entries after them', async () => {
    const database = await openDatabase();
    const fallbacks = new ModelFallbacksPreference(database.db);
    fallbacks.set({ ...deepseek, fallback: true });
    fallbacks.set({ ...kimi, fallback: true });
    fallbacks.set({ ...m3, fallback: true });
    expect(
      fallbacks.reorder([m3, { providerId: 'unknown', modelId: 'x' }, deepseek, m3]),
    ).toEqual([m3, deepseek, kimi]);
    expect(new ModelFallbacksPreference(database.db).list()).toEqual([m3, deepseek, kimi]);
    // A partial order moves the listed entry first and keeps the rest in place.
    expect(fallbacks.reorder([kimi])).toEqual([kimi, m3, deepseek]);
  });

  it('annotates catalog rows with their fallback position without reordering', () => {
    const rows = annotateModelFallbacks(
      [{ ...m3, selected: true }, { ...kimi }, { ...deepseek }],
      [deepseek, m3],
    );
    expect(rows).toEqual([
      { ...m3, selected: true, fallback: true, fallbackOrder: 1 },
      { ...kimi },
      { ...deepseek, fallback: true, fallbackOrder: 0 },
    ]);
  });
});

describe('process-local model fallbacks', () => {
  function modelEntry(ref: ModelFallbackRef): ModelProviderModelEntry {
    return {
      ...ref,
      modelConfigId: ref.modelId,
      displayName: ref.modelId,
      enabled: true,
      selected: false,
      providerSource: ref.providerId === 'minimax' ? 'provider' : 'custom_provider',
      providerKind: ref.providerId === 'minimax' ? 'minimax-managed' : 'custom',
      providerName: ref.providerId,
    };
  }
  const m3Model = modelEntry(m3);
  const kimiModel = modelEntry(kimi);

  function application(
    list: () => Promise<ModelProviderModelEntry[]>,
    fallbacks?: Pick<ModelFallbacksPreference, 'list' | 'set' | 'reorder'>,
  ) {
    return createProcessLocalApplication({
      eventBus: { subscribe: vi.fn(() => () => undefined) },
      skills: {} as never,
      plugins: {} as never,
      workspace: {} as never,
      plan: {} as never,
      peripherals: {} as never,
      modelProvider: {
        application: {
          list,
          readAdvisor: vi.fn(),
          select: vi.fn(async () => true),
          selectAdvisor: vi.fn(),
        },
        providers: {} as never,
        listProviderPresets: vi.fn(async () => []),
        oauth: {} as never,
        ...(fallbacks ? { fallbacks } : {}),
      },
    });
  }

  it('marks fallback models in the listed catalog and prunes only against a readable catalog', async () => {
    const database = await openDatabase();
    const fallbacks = new ModelFallbacksPreference(database.db);
    fallbacks.set({ ...deepseek, fallback: true });
    let catalog = async (): Promise<ModelProviderModelEntry[]> => [m3Model, kimiModel];
    const app = application(() => catalog(), fallbacks);

    // The catalog read fails: the stale entry must survive the write.
    catalog = async () => {
      throw new Error('catalog offline');
    };
    await expect(app.models?.setFallback?.({ ...kimi, fallback: true })).resolves.toBe(true);
    expect(fallbacks.list()).toEqual([deepseek, kimi]);

    catalog = async () => [m3Model, kimiModel];
    await app.models?.setFallback?.({ ...m3, fallback: true });
    expect(fallbacks.list()).toEqual([kimi, m3]);
    await expect(app.models?.list()).resolves.toEqual([
      { ...m3Model, fallback: true, fallbackOrder: 1 },
      { ...kimiModel, fallback: true, fallbackOrder: 0 },
    ]);
  });

  it('persists the fallback order through the application', async () => {
    const database = await openDatabase();
    const fallbacks = new ModelFallbacksPreference(database.db);
    fallbacks.set({ ...m3, fallback: true });
    fallbacks.set({ ...kimi, fallback: true });
    const app = application(async () => [m3Model, kimiModel], fallbacks);

    await expect(
      app.models?.reorderFallbacks?.({ fallbacks: [kimi, m3] }),
    ).resolves.toBe(true);
    expect(fallbacks.list()).toEqual([kimi, m3]);
  });

  it('lists the plain catalog when the preference store fails or is absent', async () => {
    const broken = {
      list: () => {
        throw new Error('database is locked');
      },
      set: vi.fn(),
      reorder: vi.fn(),
    };
    await expect(application(async () => [m3Model], broken).models?.list()).resolves.toEqual([
      m3Model,
    ]);
    const withoutStore = application(async () => [m3Model]);
    await expect(withoutStore.models?.list()).resolves.toEqual([m3Model]);
    expect(withoutStore.models?.setFallback).toBeUndefined();
    expect(withoutStore.models?.reorderFallbacks).toBeUndefined();
  });
});
