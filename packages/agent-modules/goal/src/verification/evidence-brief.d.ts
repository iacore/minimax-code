import type {
  TranscriptWindow,
  VerificationEvidence,
  VerificationEvidenceMode,
} from './verifier-port.js';

export declare const MAX_VERIFICATION_BRIEF_CHARS: number;
export declare const MAX_SUBAGENT_VERIFICATION_PROMPT_CHARS: number;
export declare const MAX_EVALUATOR_TAIL_CHARS: number;
export declare const MAX_EVALUATOR_TAIL_MESSAGES: number;
export declare const MAX_TRANSCRIPT_FALLBACK_CHARS: number;
export declare const MAX_TRANSCRIPT_FALLBACK_MESSAGES: number;

export interface AssembleVerificationEvidenceInput {
  readonly mode: VerificationEvidenceMode;
  readonly objectiveDigest: string;
  readonly claim?: string;
  readonly baselineRef?: string;
  readonly transcriptWindow: TranscriptWindow;
}

export declare function assembleVerificationEvidence(
  input: AssembleVerificationEvidenceInput,
): VerificationEvidence;
