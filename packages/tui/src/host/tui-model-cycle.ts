import { readFileSync } from 'node:fs';
import path from 'node:path';

const TUI_DIRECTORY = 'tui';
const TUI_MODEL_CYCLE_FILE = 'model-cycle.json';

export interface TuiModelCycleReadResult {
  readonly path: string;
  /** Cycle order for Ctrl+P: array order, or object insertion order. */
  readonly models: readonly string[];
  /** Role name → `<providerId>/<modelId>` key; empty for the array form. */
  readonly roles: Readonly<Record<string, string>>;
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
 * Reads the local model cycle list. Two shapes are accepted: a JSON array of
 * `<providerId>/<modelId>` entries cycled in order, or an object mapping role
 * names such as `default` and `fast` to entries. Roles cycle in insertion
 * order and can be passed as `--model <role>`. Invalid files fail closed to
 * an empty list with a diagnostic.
 */
export function readTuiModelCycle(dataDir: string): TuiModelCycleReadResult {
  const filePath = getTuiModelCyclePath(dataDir);
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, '')) as unknown;
    if (Array.isArray(raw)) {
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
      return { path: filePath, models, roles: {} };
    }
    if (raw !== null && typeof raw === 'object') {
      const models: string[] = [];
      const roles: Record<string, string> = {};
      for (const [role, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!role.trim()) throw new Error('model cycle roles must be non-empty names');
        if (role.includes('/')) throw new Error(`model cycle role "${role}" must not contain "/"`);
        if (typeof value !== 'string' || !value.trim()) {
          throw new Error(
            `model cycle role "${role}" must be a non-empty "<providerId>/<modelId>" string`,
          );
        }
        const entry = value.trim();
        if (!parseTuiModelCycleEntry(entry)) {
          throw new Error(`model cycle role "${role}" must be a "<providerId>/<modelId>" string`);
        }
        if (!models.includes(entry)) models.push(entry);
        roles[role.trim()] = entry;
      }
      return { path: filePath, models, roles };
    }
    throw new Error('model cycle list must be a JSON array or a role-name object');
  } catch (error) {
    if (isMissingFile(error)) return { path: filePath, models: [], roles: {} };
    return {
      path: filePath,
      models: [],
      roles: {},
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Resolves a bare `--model` value against the cycle list's roles. Values that
 * contain `/` name a provider/model and keep their meaning (undefined); a role
 * name resolves to its entry. Exact match first, then case-insensitive.
 */
export function resolveTuiModelCycleRole(
  value: string,
  list: Pick<TuiModelCycleReadResult, 'roles'>,
): { readonly role: string; readonly key: string } | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('/')) return undefined;
  const exact = list.roles[trimmed];
  if (exact) return { role: trimmed, key: exact };
  const lowered = trimmed.toLowerCase();
  for (const [role, key] of Object.entries(list.roles)) {
    if (role.toLowerCase() === lowered) return { role, key };
  }
  return undefined;
}

/**
 * Resolves a `--model` or `--advisor` CLI value: provider/model values pass
 * through unchanged, role names resolve through `<dataDir>/tui/model-cycle.json`.
 * Unknown roles throw an Error naming the available roles.
 */
export function resolveTuiModelCycleArgument(value: string, dataDir: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('/')) return trimmed;
  const list = readTuiModelCycle(dataDir);
  const resolved = resolveTuiModelCycleRole(trimmed, list);
  if (resolved) return resolved.key;
  const roles = Object.keys(list.roles);
  const detail = list.error
    ? ` (${list.error})`
    : roles.length > 0
      ? ` Available roles: ${roles.join(', ')}.`
      : '';
  throw new Error(
    `"${trimmed}" is not a model-cycle role in ${list.path}.${detail} Use provider/model or a role name.`,
  );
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
