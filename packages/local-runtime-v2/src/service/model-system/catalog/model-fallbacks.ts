import type { AppDb } from '../../../infra/db/client.js';
import { readPreferenceValue, upsertPreferenceValue } from '../../../infra/db/preference-values.js';

const MODEL_FALLBACKS_PREFERENCE_KEY = 'model-fallbacks';
const LEGACY_MODEL_FAVORITES_PREFERENCE_KEY = 'model-favorites';

export interface ModelFallbackRef {
  readonly providerId: string;
  readonly modelId: string;
}

export interface SetModelFallbackInput extends ModelFallbackRef {
  readonly fallback: boolean;
}

/**
 * The user's ordered model fallback list, stored in insertion order: a new
 * entry is appended to the end and reordering rewrites the stored order.
 * Entries only identify a model; effort, thinking and context stay with the
 * picker's normal selection flow.
 *
 * Malformed stored values degrade to an empty or partial list instead of
 * failing, and entries whose model is no longer in the catalog are kept until
 * the next write, where they are pruned against the catalog passed in.
 */
export class ModelFallbacksPreference {
  constructor(private readonly db: AppDb) {}

  list(): ModelFallbackRef[] {
    const stored = readPreferenceValue(this.db, MODEL_FALLBACKS_PREFERENCE_KEY);
    if (stored !== undefined) return sanitize(stored);
    return sanitize(readPreferenceValue(this.db, LEGACY_MODEL_FAVORITES_PREFERENCE_KEY));
  }

  /**
   * @param catalog Models currently listed; when provided, stale entries
   *   outside it are dropped. Omit it to leave existing entries untouched.
   */
  set(input: SetModelFallbackInput, catalog?: readonly ModelFallbackRef[]): ModelFallbackRef[] {
    const target = toRef(input);
    if (!target) return this.list();
    const known = catalog ? new Set(catalog.map(refKey)) : undefined;
    const current = this.list();
    const exists = current.some((entry) => refKey(entry) === refKey(target));
    const next = current.filter(
      (entry) =>
        (refKey(entry) === refKey(target) ? input.fallback : true) &&
        (!known || known.has(refKey(entry)) || refKey(entry) === refKey(target)),
    );
    // Adding an existing entry is idempotent and keeps its position.
    if (input.fallback && !exists) next.push(target);
    upsertPreferenceValue(this.db, MODEL_FALLBACKS_PREFERENCE_KEY, next);
    return next;
  }

  /**
   * Applies an order to the stored entries. Refs not currently stored are
   * ignored; stored entries missing from `ordered` keep their relative order
   * after the ordered ones.
   */
  reorder(ordered: readonly ModelFallbackRef[]): ModelFallbackRef[] {
    const current = this.list();
    const byKey = new Map(current.map((entry) => [refKey(entry), entry]));
    const placed = new Set<string>();
    const next: ModelFallbackRef[] = [];
    for (const item of ordered) {
      const ref = toRef(item);
      if (!ref) continue;
      const key = refKey(ref);
      const stored = byKey.get(key);
      if (!stored || placed.has(key)) continue;
      placed.add(key);
      next.push(stored);
    }
    for (const entry of current) {
      if (!placed.has(refKey(entry))) next.push(entry);
    }
    upsertPreferenceValue(this.db, MODEL_FALLBACKS_PREFERENCE_KEY, next);
    return next;
  }
}

/** Marks catalog rows with their fallback position without reordering them. */
export function annotateModelFallbacks<T>(
  models: readonly T[],
  fallbacks: readonly ModelFallbackRef[],
): T[] {
  const order = new Map(fallbacks.map((entry, index) => [refKey(entry), index]));
  return models.map((model) => {
    const ref = toRef(model);
    const index = ref ? order.get(refKey(ref)) : undefined;
    return index === undefined ? model : { ...model, fallback: true, fallbackOrder: index };
  });
}

export function modelFallbackRefs(models: readonly unknown[]): ModelFallbackRef[] {
  return models.flatMap((model) => {
    const ref = toRef(model);
    return ref ? [ref] : [];
  });
}

function sanitize(value: unknown): ModelFallbackRef[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: ModelFallbackRef[] = [];
  for (const item of value) {
    const ref = toRef(item);
    if (!ref || seen.has(refKey(ref))) continue;
    seen.add(refKey(ref));
    result.push(ref);
  }
  return result;
}

function toRef(value: unknown): ModelFallbackRef | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { providerId, modelId } = value as Record<string, unknown>;
  if (typeof providerId !== 'string' || typeof modelId !== 'string') return undefined;
  const provider = providerId.trim();
  const model = modelId.trim();
  return provider && model ? { providerId: provider, modelId: model } : undefined;
}

function refKey(ref: ModelFallbackRef): string {
  return `${ref.providerId}\u0000${ref.modelId}`;
}
