import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { PiBeforeLlmCallHookInput } from '@mavis/agent-core/pi-turn-runner';

type LocalContextMessage = PiBeforeLlmCallHookInput['messages'][number];
type MediaDetail = 'low' | 'default' | 'high';

interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageTokenEstimateOptions {
  model?: { id?: string; name?: string; provider?: string };
}

/**
 * Only the fields `estimateImageBlockTokens` actually reads.
 */
export type VisualPricingModel = ImageTokenEstimateOptions['model'];

/**
 * Default fallback when the header cannot be parsed (unknown format,
 * truncated data, or no dimensions).
 * @internal Exported only for focused tests.
 */
export declare const FALLBACK_IMAGE_TOKENS: number;

export declare function messagesContainImageData(messages: readonly LocalContextMessage[]): boolean;

/**
 * The one message-counting path for everything that has to agree on how much a
 * request costs: the compaction trigger, checkpoint candidate selection, the
 * context-usage donut and the dynamic output budget.
 */
export declare function countMessagesWithVisualPricing(
  messages: readonly AgentMessage[],
  model: VisualPricingModel,
): number;

/**
 * Estimate visual tokens for one image (or video) block. Parses dimensions
 * from the base64 header and simulates the provider resize; falls back to
 * `FALLBACK_IMAGE_TOKENS` when the data is missing or unparseable.
 */
export declare function estimateImageBlockTokens(
  block: Record<string, unknown>,
  options?: ImageTokenEstimateOptions,
): number;

/**
 * Replicates the provider resize helper: binary-search the largest
 * proportional scale whose resized dimensions satisfy both the edge cap
 * and the visual-token cap, then count 28px patches on the result.
 * @internal Exported only for focused tests.
 */
export declare function estimateVisualTokensForDimensions(width: number, height: number): number;

/**
 * minimax-M helper mirrors the provider formula, whose public signature uses
 * (H, W, detail, is_video, max_long_side_pixel), so height intentionally comes
 * before width here.
 * @internal Exported only for focused tests.
 */
export declare function estimateMiniMaxMVisualTokensForDimensions(input: {
  height: number;
  width: number;
  detail?: MediaDetail;
  isVideo?: boolean;
  maxLongSidePixel?: number;
}): number;

/**
 * Parse width/height from a base64 image payload (PNG/JPEG/GIF/WebP).
 * @internal Exported only for focused tests.
 */
export declare function parseImageDimensionsFromBase64(data: string): ImageDimensions | undefined;
