/**
 * Canonical weak-to-strong rank for well-known reasoning effort keywords.
 *
 * Matched case-insensitively while preserving the caller's authored casing for
 * upstream provider payloads. The provider-default keyword `default` ranks below
 * every concrete level because it leaves the effort field unset; synonyms at the
 * same tier share a rank so stable sorting preserves their relative order.
 */
const KNOWN_THINKING_EFFORT_RANKS: Readonly<Record<string, number>> = {
  default: 0,
  off: 1,
  none: 1,
  on: 2,
  minimal: 3,
  min: 3,
  low: 4,
  light: 4,
  medium: 5,
  med: 5,
  normal: 5,
  standard: 5,
  high: 6,
  xhigh: 7,
  'x-high': 7,
  max: 8,
  maximum: 8,
  ultra: 9,
};

export function getKnownThinkingEffortRank(effort: string): number | undefined {
  return KNOWN_THINKING_EFFORT_RANKS[effort.trim().toLowerCase()];
}

/**
 * Keyword meaning "leave the request reasoning effort field unset" so the
 * provider's own default applies, while reasoning itself stays enabled.
 */
export const PROVIDER_DEFAULT_THINKING_EFFORT = 'default';

export function isThinkingEffortUnset(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.trim().toLowerCase() === PROVIDER_DEFAULT_THINKING_EFFORT
  );
}

/**
 * Whether a model's declared effort options include the provider-default
 * keyword, so `default` is a concrete wire value for that model. Every other
 * provider resolves the keyword to an unset effort field instead.
 */
export function declaresDefaultEffortOption(options: readonly string[] | undefined): boolean {
  return (
    options?.some(
      (option) => option.trim().toLowerCase() === PROVIDER_DEFAULT_THINKING_EFFORT,
    ) ?? false
  );
}

/**
 * The effort options a model offers for selection: the declared options plus
 * the provider-default keyword, which every protocol accepts by leaving the
 * effort field unset. An empty list stays empty because a model without
 * declared effort levels has no effort control to offer.
 */
export function withProviderDefaultEffortOption(options: readonly string[]): string[] {
  if (options.length === 0 || declaresDefaultEffortOption(options)) return [...options];
  return [PROVIDER_DEFAULT_THINKING_EFFORT, ...options];
}

/**
 * Keyword meaning "turn reasoning off" rather than "run at this effort".
 * Each wire protocol signals the disabled state in its own way.
 */
export function isThinkingEffortDisabled(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const effort = value.trim().toLowerCase();
  return effort === 'none' || effort === 'off';
}

/**
 * Sorts recognized effort keywords from lowest to highest while keeping
 * unrecognized vendor-specific or sentinel names in their original slot indices.
 */
export function sortThinkingEffortOptions(options: readonly string[]): string[] {
  const knownSlots: number[] = [];
  const knownItems: { readonly option: string; readonly rank: number; readonly order: number }[] =
    [];
  for (const [index, option] of options.entries()) {
    const rank = getKnownThinkingEffortRank(option);
    if (rank === undefined) continue;
    knownSlots.push(index);
    knownItems.push({ option, rank, order: index });
  }
  if (knownItems.length < 2) return [...options];
  knownItems.sort((left, right) => left.rank - right.rank || left.order - right.order);
  const sorted = [...options];
  for (const [i, slot] of knownSlots.entries()) {
    const item = knownItems[i];
    if (item) sorted[slot] = item.option;
  }
  return sorted;
}

/**
 * Trims, drops blank/non-string entries, deduplicates preserving first-seen
 * casing, and orders recognized effort keywords from lowest to highest.
 */
export function normalizeThinkingEffortList(values: readonly unknown[]): string[] {
  const options: string[] = [];
  const seen = new Set<string>();
  for (const candidate of values) {
    if (typeof candidate !== 'string') continue;
    const option = candidate.trim();
    if (!option || seen.has(option)) continue;
    seen.add(option);
    options.push(option);
  }
  return sortThinkingEffortOptions(options);
}
