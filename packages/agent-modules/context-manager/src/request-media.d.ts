import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import type { RequestImage } from '@mavis/agent-core/pi-turn-runner';

import type { ImageDecodeDeferral } from './image-decode-gate.js';

/** Strictest known per-image provider limit, in base64 bytes. */
export declare const PROVIDER_IMAGE_MAX_BASE64_BYTES: number;

/** Images one provider request may carry. */
export interface RequestMediaBudget {
  readonly maxImages: number;
  /** Base64 bytes of all images; video is counted by number only. */
  readonly maxImageBytes: number;
}

/**
 * Budget from the model's declared image limit and the host's request body
 * limit, so each API is controlled by its own model configuration.
 */
export declare function resolveRequestMediaBudget(input: {
  readonly model: Model<Api>;
  readonly maxSerializedInputBytes?: number;
}): RequestMediaBudget;

/** Low watermark: half of each limit, keeping at least one image. */
export declare function halfRequestMediaBudget(budget: RequestMediaBudget): RequestMediaBudget;

/**
 * Images this request sends and the ones it replaces with a placeholder.
 *
 * Images are replayed in history order. Once the kept images exceed either
 * limit of `budget`, the oldest are dropped until both fall to half of it; the
 * newest image is always kept unless it alone exceeds the per-image limit.
 */
export declare function selectRequestImages(
  messages: readonly AgentMessage[],
  budget: RequestMediaBudget,
): { readonly kept: RequestImage[]; readonly dropped: RequestImage[] };

/** The request copy `selectRequestImages` allows; canonical history is untouched. */
export declare function boundRequestMedia<T extends AgentMessage>(
  messages: readonly T[],
  budget: RequestMediaBudget,
): { readonly messages: T[]; readonly omittedCount: number };

/**
 * A provider rejection that compacting the history can fix: a context overflow
 * by tokens or request bytes, or an image count or size limit.
 */
export declare function isRequestMediaRejection(message: AssistantMessage): boolean;

/**
 * Thinking signatures of prefix-bound models are tied to the exact system
 * prompt, tools and history they were produced on, so every thinking block is
 * removed from the isolated summary request copy.
 */
export declare function withoutThinking<T extends AgentMessage>(messages: readonly T[]): T[];

/** Placeholder for an image a request leaves out; history still has it. */
export declare function omittedRequestImageText(path: string | undefined): string;

/** Stands in for an image a checkpoint summary request does not carry. */
export declare function checkpointImageText(path: string | undefined): string;

export interface EncodedRequestImage {
  readonly data: string;
  readonly mimeType: string;
}

/** Size every image entering the conversation is encoded down to. */
export interface RequestImageEncoding {
  /** Pixels; a wider image is scaled down, keeping its aspect ratio. */
  readonly maxWidth: number;
  /** Pixels; a taller image is scaled down, keeping its aspect ratio. */
  readonly maxHeight: number;
  /** Base64 bytes of one image; a larger one is re-encoded, then scaled down. */
  readonly maxBase64Bytes: number;
}

/** Default `requestMedia.image`. */
export declare const DEFAULT_REQUEST_IMAGE_ENCODING: Readonly<RequestImageEncoding>;

/**
 * Re-encode an image entering the conversation so every provider the session
 * may switch to accepts it: within `encoding.maxWidth` × `encoding.maxHeight`
 * and `encoding.maxBase64Bytes` of base64 data.
 */
export declare function encodeRequestImage(
  bytes: Uint8Array,
  mimeType: string,
  encoding?: RequestImageEncoding,
): Promise<EncodedRequestImage | 'undecodable' | ImageDecodeDeferral | undefined>;

export interface EncodedRequestImageDetails {
  readonly image: EncodedRequestImage;
  readonly width: number;
  readonly height: number;
  /** Maps coordinates on a shrunk image back to the original; absent when the size is unchanged. */
  readonly dimensionNote?: string;
}

/** `encodeRequestImage` with the encoded size and its note on the original size. */
export declare function encodeRequestImageDetails(
  bytes: Uint8Array,
  mimeType: string,
  encoding?: RequestImageEncoding,
): Promise<EncodedRequestImageDetails | 'undecodable' | ImageDecodeDeferral | undefined>;

/**
 * `encodeRequestImage` over every base64 image block; `undefined` when none
 * changed.
 */
export declare function encodeRequestImageBlocks<T extends { readonly type: string }>(
  blocks: readonly T[],
  encoding?: RequestImageEncoding,
): Promise<T[] | undefined>;
