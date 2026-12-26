/**
 * Effect Schema evaluator verdict parsing: trimmed text, strict shapes, and the
 * static JSON Schema handed to the model.
 */

import { describe, expect, it } from 'vitest';

import {
  evaluatorVerdictJsonSchema,
  parseVerificationVerdictJson,
} from '../../../src/verification/evaluator-adapter.js';

describe('evaluator verdict parsing', () => {
  it('decodes every verdict shape and trims text', () => {
    expect(parseVerificationVerdictJson('{"verdict":"met","reason":"  done  "}')).toEqual({
      verdict: 'met',
      reason: 'done',
    });
    expect(
      parseVerificationVerdictJson('{"verdict":"not_met","reason":"no","missing":["x"]}'),
    ).toEqual({ verdict: 'not_met', reason: 'no', missing: ['x'] });
    expect(
      parseVerificationVerdictJson('{"verdict":"impossible","reason":"no","blocker":"b"}'),
    ).toEqual({ verdict: 'impossible', reason: 'no', blocker: 'b' });
    expect(
      parseVerificationVerdictJson('{"verdict":"inconclusive","reason":"no","code":"c"}'),
    ).toEqual({ verdict: 'inconclusive', reason: 'no', code: 'c' });
  });

  it('rejects excess fields, missing fields, blank text and bad JSON', () => {
    expect(parseVerificationVerdictJson('{"verdict":"met","reason":"done","extra":1}')).toBeUndefined();
    expect(parseVerificationVerdictJson('{"verdict":"met"}')).toBeUndefined();
    expect(parseVerificationVerdictJson('{"verdict":"met","reason":"   "}')).toBeUndefined();
    expect(
      parseVerificationVerdictJson('{"verdict":"not_met","reason":"no","missing":[]}'),
    ).toBeUndefined();
    expect(parseVerificationVerdictJson('{"verdict":"other","reason":"no"}')).toBeUndefined();
    expect(parseVerificationVerdictJson('not json')).toBeUndefined();
  });

  it('keeps the static JSON Schema exposed to the evaluator model', () => {
    expect(evaluatorVerdictJsonSchema()).toMatchObject({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
    });
    expect((evaluatorVerdictJsonSchema().oneOf as unknown[]).length).toBe(4);
  });
});
