import type { AssistantMessage } from '@earendil-works/pi-ai';

/**
 * Reason of the request that follows a response cut off by the output limit
 * before any visible reply.
 */
export declare const OUTPUT_LIMIT_RETRY_REASON: 'output_limit_without_reply';
/**
 * Failure reason once the recovery requests are spent. It reaches product
 * surfaces as the turn failure message, where it is recognized as a stable marker.
 */
export declare const OUTPUT_LIMIT_EXHAUSTED_REASON: 'output_limit_exhausted';
export declare const DEFAULT_OUTPUT_LIMIT_MAX_RETRIES: 3;

/**
 * Request-only reminder for a continuation whose kept reasoning a compaction
 * folded into its summary: the continuation hint then points at nothing.
 */
export declare const OUTPUT_LIMIT_COMPACTED_PROMPT: string;

export type OutputLimitRecoveryDecision =
  /** Not a cut-off response, and no recovery was in progress. */
  | { readonly kind: 'none' }
  /** A response arrived normally after `attempts` recovery requests. */
  | { readonly kind: 'recovered'; readonly attempts: number }
  /** Keep the cut-off reasoning and ask the model to continue from it with `prompt`. */
  | {
      readonly kind: 'continue';
      /** Recovery requests for this step, including this one. */
      readonly attempts: number;
      readonly prompt: string;
    }
  /**
   * Drop the response and repeat the request with `prompt` appended: it was cut
   * inside a tool call, whose arguments are incomplete, or has no reasoning to keep.
   */
  | {
      readonly kind: 'retry';
      /** Recovery requests for this step, including this one. */
      readonly attempts: number;
      readonly truncatedToolCall: boolean;
      readonly prompt: string;
    }
  /** Still cut off after `attempts` recovery requests; fail the turn. */
  | { readonly kind: 'exhausted'; readonly attempts: number; readonly truncatedToolCall: boolean };

export declare function decideOutputLimitRecovery(
  response: AssistantMessage,
  attempts: number,
  maxRetries?: number,
): OutputLimitRecoveryDecision;

/** Whether `message` is a response the output limit cut off before any visible text. */
export declare function isOutputLimitCutOff(message: unknown): boolean;
