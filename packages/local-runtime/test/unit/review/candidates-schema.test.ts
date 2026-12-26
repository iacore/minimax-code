/**
 * Effect Schema review candidate validation: strict candidate documents,
 * per-finding diagnostics, and duplicate correction keys.
 */

import { describe, expect, it } from 'vitest';

import {
  applyReviewCandidateCorrections,
  parseReviewCandidateCorrections,
  parseReviewCandidateText,
  projectReviewCandidates,
  type PendingReviewProjection,
} from '../../../src/review/candidates.js';

const context = { workspace: '/tmp', reviewRunId: 'run-1', trigger: 'slash', mode: 'inline' } as const;

function candidateXml(verdict: string, findings: string): string {
  return `<review-candidates version="2" verdict="${verdict}"><summary>ok</summary><findings>${findings}</findings></review-candidates>`;
}

const FINDING = '<finding priority="P1"><target type="file" path="a.ts" state="deleted"/><title>t</title><content>c</content></finding>';
const INVALID_FINDING = '<finding priority="P9"><target type="file" path="a.ts" state="deleted"/><title>t</title><content>c</content></finding>';

describe('review candidate schemas', () => {
  it('accepts a passing document with no findings and rejects one with findings', () => {
    expect(parseReviewCandidateText(candidateXml('pass', ''))).toMatchObject({
      type: 'code_review_candidates',
      version: 2,
      verdict: 'pass',
      findings: [],
    });
    expect(() => parseReviewCandidateText(candidateXml('pass', FINDING))).toThrow();
  });

  it('keeps invalid findings as diagnostics with the failing path', async () => {
    const candidates = parseReviewCandidateText(candidateXml('needs-changes', INVALID_FINDING));
    if (candidates.verdict !== 'needs-changes') throw new Error('expected needs-changes');
    const partition = await projectReviewCandidates(candidates, context);
    expect(partition.invalid).toHaveLength(1);
    const diagnostic = partition.invalid[0]!.diagnostic.message;
    expect(diagnostic).toContain('Invalid finding schema');
    expect(diagnostic).toContain('priority');
  });

  it('rejects duplicate correction candidate keys', () => {
    const xml =
      '<review-candidate-corrections version="1"><correction candidate-key="finding_1" action="drop"/><correction candidate-key="finding_1" action="drop"/></review-candidate-corrections>';
    expect(() => parseReviewCandidateCorrections(xml)).toThrow(/Duplicate candidateKey: finding_1/);
  });

  it('drops a pending invalid finding through a decoded correction', async () => {
    const pending: PendingReviewProjection = {
      summary: 'ok',
      verdict: 'needs-changes',
      annotations: [],
      invalid: [
        {
          candidateKey: 'finding_1',
          finding: {},
          diagnostic: { message: 'Invalid finding schema', changedRanges: [] },
        },
      ],
    };
    const corrections = parseReviewCandidateCorrections(
      '<review-candidate-corrections version="1"><correction candidate-key="finding_1" action="drop"/></review-candidate-corrections>',
    );
    const applied = await applyReviewCandidateCorrections(pending, corrections, context);
    expect(applied).toEqual({ annotations: [], explicitlyDropped: 1, failedCorrections: 0 });
  });
});
