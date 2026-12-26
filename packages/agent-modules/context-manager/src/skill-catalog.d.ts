import type { TokenEstimator } from './token-estimator.js';

export declare const SKILL_NAME_ONLY_NOTICE: string;

export type LocalSkillCatalogTokenEstimator = Pick<TokenEstimator, 'estimateTextTokens'>;

export interface LocalSkillsCatalogEntry {
  name: string;
  description: string;
  builtin: boolean;
}

/** How often a Skill was loaded; times are Unix ms. */
export interface SkillCatalogUsage {
  readonly useCount: number;
  readonly lastUsedAtMs: number;
  /** When the Skill first appeared in a catalog; only hosts that track it set it. */
  readonly firstSeenAtMs?: number;
}

/** Usage by `normalizeSkillUsageKey(name)`. */
export type SkillCatalogUsageMap = ReadonlyMap<string, SkillCatalogUsage>;

export interface LocalSkillsCatalogRenderOptions {
  contextWindowTokens?: number;
  tokenEstimator?: LocalSkillCatalogTokenEstimator;
  usage?: SkillCatalogUsageMap;
  /**
   * Reference time for usage decay and new-skill protection; callers pass the
   * window start so the catalog stays stable within a window. Absent: no decay
   * and no new-skill protection.
   */
  nowMs?: number;
}

export interface LocalSkillsCatalogRenderResult {
  /** '' when there are no skills. */
  catalog: string;
  /** Non-protected skills with a non-empty description listed name-only for the budget. */
  descriptionsDropped: number;
  /** Raw names of the Skills counted by `descriptionsDropped`. */
  nameOnly: ReadonlySet<string>;
  /** Some description exceeded the 1,024-code-point cap. */
  descriptionCapTruncated: boolean;
  /** Estimated tokens of `catalog`. */
  catalogTokens: number;
}

/** Key of a Skill in usage maps: trimmed, NFKC-normalized, lowercase. */
export declare function normalizeSkillUsageKey(name: string): string;

/** The description budget B: min(2% of the context window, 5,000 tokens). */
export declare function resolveSkillCatalogBudgetTokens(contextWindowTokens?: number): number;

/** A description as the catalog shows it before any cap: whitespace collapsed and trimmed. */
export declare function normalizeSkillCatalogDescription(description: string): string;

/**
 * The description as catalog lines, signatures and updates show it: normalized,
 * whole for protected Skills, capped at 1,024 code points for the others.
 */
export declare function skillCatalogDescription(
  entry: Pick<LocalSkillsCatalogEntry, 'name' | 'description'>,
): string;

export declare function renderLocalSkillsCatalogResult(
  skills: readonly LocalSkillsCatalogEntry[],
  options?: LocalSkillsCatalogRenderOptions,
): LocalSkillsCatalogRenderResult;

/** `descriptionTokens` of a catalog rendered by this renderer with `described` placed. */
export declare function measureSkillCatalogDescriptionTokens(
  skills: readonly LocalSkillsCatalogEntry[],
  described: readonly string[],
  options?: Pick<LocalSkillsCatalogRenderOptions, 'tokenEstimator'>,
): number;
