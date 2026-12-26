import type {
  VerificationAttempt,
  VerificationResult,
  VerificationUsage,
  VerifierPort,
} from './verifier-port.js';

export type EvaluatorRetryDecision = {
  readonly kind: 'terminal' | 'retry' | 'recover';
  readonly errorKind?: string;
  readonly retryAfterMs?: number;
};

export interface EvaluatorCallLease {
  readonly signal: AbortSignal;
  readonly classifyFailure?: (
    error: unknown,
  ) => EvaluatorRetryDecision | undefined | Promise<EvaluatorRetryDecision | undefined>;
  readonly recover?: (input: {
    readonly signal: AbortSignal;
    readonly deadlineAt: number;
  }) => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface EvaluatorCallLifecycle {
  readonly lease: EvaluatorCallLease;
  readonly deadlineAt: number;
}

export type EvaluatorRouteKind =
  | 'managed_token_plan'
  | 'minimax_api_key'
  | 'custom_provider'
  | 'configured_provider';

export interface EvaluatorRouteIdentity {
  readonly kind: EvaluatorRouteKind;
  readonly providerId?: string;
}

export interface EvaluatorModelCallInput {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly images?: VerificationAttempt['objectiveImages'];
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly maxTokens: number;
  readonly timeoutMs: number;
  readonly tools: readonly [];
  readonly thinking: 'off';
  readonly signal: AbortSignal;
}

export interface EvaluatorModelCallResult {
  readonly text: string;
  readonly tokens: number | null;
  readonly incomplete: boolean;
}

export type EvaluatorModelCallFailureCode = 'api_error' | 'input_too_large' | 'timeout' | 'aborted';

export declare class EvaluatorModelCallError extends Error {
  override readonly name: 'EvaluatorModelCallError';
  readonly code: EvaluatorModelCallFailureCode;
  readonly tokens: number | null;
  readonly incomplete: boolean;
  constructor(
    code: EvaluatorModelCallFailureCode,
    message: string,
    tokens?: number | null,
    incomplete?: boolean,
    options?: ErrorOptions,
  );
}

export interface EvaluatorModelPort {
  readonly workerRoute: EvaluatorRouteIdentity;
  readonly evaluatorRoute: EvaluatorRouteIdentity;
  call(input: EvaluatorModelCallInput): Promise<EvaluatorModelCallResult>;
}

export interface EvaluatorAdapterOptions {
  readonly model: EvaluatorModelPort;
  readonly maxTokens: number;
  readonly timeoutSeconds: number;
  readonly maxRetries: number;
  readonly nowMs?: () => number;
  readonly lifecycle?: EvaluatorCallLifecycle;
  readonly sessionId?: string;
  readonly turnId?: string;
}

export declare function createEvaluatorVerifierAdapter(
  options: EvaluatorAdapterOptions,
): VerifierPort;
export declare function evaluatorVerdictJsonSchema(): Readonly<Record<string, unknown>>;
export declare function parseVerificationVerdictJson(text: string): import('./verifier-port.js').VerificationVerdict | undefined;
