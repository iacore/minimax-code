import { describe, expect, it } from 'vitest';
import {
  getKnownThinkingEffortRank,
  isThinkingEffortDisabled,
  normalizeThinkingEffortList,
  sortThinkingEffortOptions,
  withProviderDefaultEffortOption,
} from '../../src/thinking-effort.js';

describe('thinking-effort keyword ordering', () => {
  it('orders standard effort ladders from weak to strong', () => {
    expect(normalizeThinkingEffortList(['high', 'medium', 'low'])).toEqual([
      'low',
      'medium',
      'high',
    ]);
    expect(
      normalizeThinkingEffortList(['ultra', 'max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none']),
    ).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    expect(normalizeThinkingEffortList(['on', 'off'])).toEqual(['off', 'on']);
  });

  it('recognizes none/off as the disabled keyword regardless of casing or padding', () => {
    for (const value of ['none', 'NONE', ' off ', 'Off']) {
      expect(isThinkingEffortDisabled(value)).toBe(true);
    }
    for (const value of ['default', 'minimal', '', 'disabled', undefined, 0]) {
      expect(isThinkingEffortDisabled(value)).toBe(false);
    }
  });

  it('sorts the provider-default sentinel below every concrete effort', () => {
    expect(normalizeThinkingEffortList(['low', 'default', 'high', 'none'])).toEqual([
      'default',
      'none',
      'low',
      'high',
    ]);
  });

  it('matches case-insensitively while preserving authored casing', () => {
    expect(normalizeThinkingEffortList(['MAX', 'High', 'Low'])).toEqual(['Low', 'High', 'MAX']);
    expect(getKnownThinkingEffortRank(' XHigh ')).toBe(getKnownThinkingEffortRank('x-high'));
  });

  it('keeps equal-rank synonyms stable in input order', () => {
    expect(normalizeThinkingEffortList([' low ', 'light', 'low', '', 'max'])).toEqual([
      'low',
      'light',
      'max',
    ]);
    expect(normalizeThinkingEffortList(['none', 'off', 'high'])).toEqual(['none', 'off', 'high']);
  });

  it('preserves unrecognized vendor tiers in their original slots', () => {
    expect(sortThinkingEffortOptions(['custom-tier', 'turbo'])).toEqual(['custom-tier', 'turbo']);
    expect(sortThinkingEffortOptions(['default', 'high', 'medium', 'low'])).toEqual([
      'default',
      'low',
      'medium',
      'high',
    ]);
    expect(sortThinkingEffortOptions(['low', 'default', 'high'])).toEqual([
      'default',
      'low',
      'high',
    ]);
    expect(sortThinkingEffortOptions(['nano-tier', 'high', 'low', 'megathink'])).toEqual([
      'nano-tier',
      'low',
      'high',
      'megathink',
    ]);
  });
});

describe('withProviderDefaultEffortOption', () => {
  it('prepends the provider-default keyword when the model declares other options', () => {
    expect(withProviderDefaultEffortOption(['none', 'low', 'high', 'max'])).toEqual([
      'default',
      'none',
      'low',
      'high',
      'max',
    ]);
  });

  it('keeps an empty option list empty and never duplicates the keyword', () => {
    expect(withProviderDefaultEffortOption([])).toEqual([]);
    expect(withProviderDefaultEffortOption(['default', 'low'])).toEqual(['default', 'low']);
    expect(withProviderDefaultEffortOption(['low', 'Default'])).toEqual(['low', 'Default']);
  });
});
