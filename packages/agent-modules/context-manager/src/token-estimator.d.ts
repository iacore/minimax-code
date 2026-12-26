import type { AgentMessage } from '@earendil-works/pi-agent-core';

export interface ContextTokenEstimate {
  /** Estimated total tokens consumed by `messages`. */
  tokens: number;
  /**
   * Provider-reported usage at the last successful assistant message — the
   * ground-truth portion of `tokens`. `0` when no assistant usage was found.
   */
  usageTokens: number;
  /**
   * Estimator-computed token count for messages after `lastUsageIndex`. When
   * `lastUsageIndex` is `null`, this equals `tokens` (full estimate).
   */
  trailingTokens: number;
  /** Index of the assistant message whose usage block was used, or `null`. */
  lastUsageIndex: number | null;
}

export interface TokenEstimator {
  /** Estimate tokens for raw text without message structural overhead. */
  estimateTextTokens(text: string): number;
  /** Return the shared stand-in used for one model-visible image/video block. */
  estimateVisualTokens(): number;
  estimateMessage(message: AgentMessage): number;
  /** Estimate tokens for an arbitrary sequence of messages (no ground truth). */
  estimateMessages(messages: AgentMessage[]): number;
  /**
   * Estimate context tokens for a transcript, preferring provider usage as the
   * prefix ground-truth. Mirrors pi-agent-core's `estimateContextTokens`
   * contract.
   */
  estimateContextTokens(messages: AgentMessage[]): ContextTokenEstimate;
}

/** Pluggable encoder seam — tests inject deterministic encoders. */
export type EncodeFn = (text: string) => number[] | Uint32Array;

export declare class BpeTokenEstimator implements TokenEstimator {
  /**
   * @param encoder Override the default o200k_base tokenizer. Tests inject
   * deterministic encoders; production passes no argument so the default GPT-4o
   * BPE token counter is used.
   */
  constructor(encoder?: EncodeFn);
  estimateTextTokens(text: string): number;
  estimateVisualTokens(): number;
  estimateMessage(message: AgentMessage): number;
  estimateMessages(messages: AgentMessage[]): number;
  estimateContextTokens(messages: AgentMessage[]): ContextTokenEstimate;
}

/**
 * Default factory — single shared `BpeTokenEstimator` instance reusing the
 * module-loaded token counter.
 */
export declare function createDefaultTokenEstimator(): TokenEstimator;

export declare function createDefaultContextTokenEstimator(): TokenEstimator;
