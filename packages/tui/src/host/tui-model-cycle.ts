import { readFileSync } from 'node:fs';
import path from 'node:path';

const TUI_DIRECTORY = 'tui';
const TUI_MODEL_CYCLE_FILE = 'model-cycle.json';

export interface TuiModelCycleReadResult {
  readonly path: string;
  readonly models: readonly string[];
  readonly error?: string;
}

export interface TuiModelCycleTarget {
  readonly providerId: string;
  readonly modelId: string;
  readonly key: string;
}

/** Resolve the local model cycle list without touching config.yaml. */
export function getTuiModelCyclePath(dataDir: string): string {
  return path.join(dataDir, TUI_DIRECTORY, TUI_MODEL_CYCLE_FILE);
}

/**
 * Reads the local model cycle list: a JSON array of `<providerId>/<modelId>`
 * entries, for example the `default` and `fast` roles a user switches between
 * with Ctrl+P. Invalid files fail closed to an empty list with a diagnostic.
 */
export function readTuiModelCycle(dataDir: string): TuiModelCycleReadResult {
  const filePath = getTuiModelCyclePath(dataDir);
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, '')) as unknown;
    if (!Array.isArray(raw)) throw new Error('model cycle list must be a JSON array');
    const models: string[] = [];
    for (const [index, value] of raw.entries()) {
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(
          `model cycle entry ${index} must be a non-empty "<providerId>/<modelId>" string`,
        );
      }
      const entry = value.trim();
      if (!parseTuiModelCycleEntry(entry)) {
        throw new Error(`model cycle entry ${index} must be a "<providerId>/<modelId>" string`);
      }
      if (!models.includes(entry)) models.push(entry);
    }
    return { path: filePath, models };
  } catch (error) {
    if (isMissingFile(error)) return { path: filePath, models: [] };
    return {
      path: filePath,
      models: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Splits `<providerId>/<modelId>`; the model id may itself contain `/`. */
export function parseTuiModelCycleEntry(entry: string): TuiModelCycleTarget | undefined {
  const slash = entry.indexOf('/');
  if (slash <= 0 || slash === entry.length - 1) return undefined;
  const providerId = entry.slice(0, slash).trim();
  const modelId = entry.slice(slash + 1).trim();
  if (!providerId || !modelId || /\s/u.test(providerId)) return undefined;
  return { providerId, modelId, key: `${providerId}/${modelId}` };
}

/**
 * The entry after the current model, wrapping to the first; the first entry
 * when the current model is not in the list.
 */
export function nextTuiModelCycleEntry(
  models: readonly string[],
  currentKey: string | undefined,
): { readonly entry: string; readonly index: number } | undefined {
  if (models.length === 0) return undefined;
  const index = currentKey ? models.indexOf(currentKey) : -1;
  const nextIndex = (index + 1) % models.length;
  const entry = models[nextIndex];
  return entry === undefined ? undefined : { entry, index: nextIndex };
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}
