import type {
  VerificationAttempt,
  VerificationResult,
  VerificationTraceRef,
  VerificationUsage,
  VerificationVerdict,
  VerifierPort,
} from './verifier-port.js';

export type SubagentModelVerdict = 'pass' | 'fail' | 'partial';

export interface SubagentVerificationRunInput {
  readonly attempt: VerificationAttempt;
  readonly profile: string;
  readonly prompt: string;
  readonly maxTurns?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly signal: AbortSignal;
  readonly onTrace?: (traceRef: VerificationTraceRef) => void;
}

export interface SubagentVerificationRunResult {
  readonly finalText: string;
  readonly verdictProse: string;
  readonly modelVerdict?: SubagentModelVerdict;
  readonly tokens: number | null;
  readonly childTurns: number;
  readonly incomplete: boolean;
  readonly traceRef?: VerificationTraceRef;
}

export interface SubagentVerificationExecutionPort {
  run(input: SubagentVerificationRunInput): Promise<SubagentVerificationRunResult>;
}

export interface SubagentVerifierAdapterOptions {
  readonly profile: string;
  readonly requiredProfile: string;
  readonly maxTurns?: number;
  readonly maxTokens?: number;
  readonly timeoutSeconds?: number;
  readonly execution: SubagentVerificationExecutionPort;
  readonly nowMs?: () => number;
}

export declare function createSubagentVerifierAdapter(
  options: SubagentVerifierAdapterOptions,
): VerifierPort;
