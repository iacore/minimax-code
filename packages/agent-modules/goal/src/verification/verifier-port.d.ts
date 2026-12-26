import type { ThreadGoalAttachment } from '../types.js';

export interface TranscriptWindow {
  readonly messages: readonly unknown[];
  readonly truncated: boolean;
  readonly truncationNote?: string;
}

export type VerificationEvidenceMode = 'brief' | 'transcript';

export interface VerificationEvidence {
  readonly mode: VerificationEvidenceMode;
  readonly serializedBrief: string;
  readonly briefChars: number;
  readonly serializedEvaluatorTail: string;
  readonly evaluatorTailTruncated: boolean;
  readonly serializedTranscript: string;
  readonly transcriptTruncated: boolean;
}

export type VerificationBackend = 'evaluator' | 'subagent';

export interface VerificationHostContext {
  readonly completionProposal: {
    readonly observed: true;
    readonly status: 'complete';
    readonly turnId: string;
  };
  readonly settlement: {
    readonly phase: 'awaiting_verifier';
    readonly durableStatusAtDispatch: 'active';
    readonly transitionOnMet: 'complete(verifier_met)';
  };
}

export interface VerificationAttempt {
  readonly goalId: string;
  readonly sessionId: string;
  readonly goalUpdatedAt: number;
  readonly hostContext: VerificationHostContext;
  readonly objective: string;
  readonly objectiveResources?: readonly ThreadGoalAttachment[];
  readonly objectiveImages?: readonly { readonly data: string; readonly mimeType: string }[];
  readonly objectiveDigest: string;
  readonly turnId: string;
  readonly transcriptWindow: TranscriptWindow;
  readonly evidence: VerificationEvidence;
  readonly finalAssistantText?: string;
  readonly completionSummary?: string;
  readonly backend: VerificationBackend;
  readonly workerModelKey: string;
  readonly maxTokens?: number;
}

export interface TranscriptWindowReader {
  capture(sessionId: string): Promise<TranscriptWindow>;
}

export type VerificationVerdict =
  | { readonly verdict: 'met'; readonly reason: string }
  | {
      readonly verdict: 'not_met';
      readonly reason: string;
      readonly missing: readonly string[];
    }
  | {
      readonly verdict: 'impossible';
      readonly reason: string;
      readonly blocker: string;
    }
  | {
      readonly verdict: 'inconclusive';
      readonly reason: string;
      readonly code: string;
    };

export interface VerificationUsage {
  readonly tokens: number | null;
  readonly activeSeconds: number;
  readonly childTurns?: number;
  readonly incomplete: boolean;
}

export interface VerificationTraceRef {
  readonly sessionId: string;
  readonly turnId?: string;
}

export interface VerificationResult {
  readonly backend: VerificationBackend;
  readonly verdict: VerificationVerdict;
  readonly usage: VerificationUsage;
  readonly traceRef?: VerificationTraceRef;
}

export type VerificationDispatchFailureCode =
  | 'route_unavailable'
  | 'timeout'
  | 'api_error'
  | 'schema_error'
  | 'input_too_large'
  | 'spawn_failed'
  | 'child_crash'
  | 'child_budget_exhausted'
  | 'capability_violation'
  | 'aborted';

export declare class VerificationDispatchError extends Error {
  override readonly name: 'VerificationDispatchError';
  readonly code: VerificationDispatchFailureCode;
  readonly usage: VerificationUsage;
  readonly traceRef?: VerificationTraceRef;
  constructor(
    code: VerificationDispatchFailureCode,
    message: string,
    usage: VerificationUsage,
    options?: ErrorOptions & { readonly traceRef?: VerificationTraceRef },
  );
}

export interface VerifierPort {
  dispatch(attempt: VerificationAttempt, signal: AbortSignal): Promise<VerificationResult>;
}
