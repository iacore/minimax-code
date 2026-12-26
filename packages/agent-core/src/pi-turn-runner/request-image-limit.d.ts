import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Message, Model } from '@earendil-works/pi-ai';

export declare const DEFAULT_MAX_IMAGES_PER_REQUEST: 20;

export interface ModelRequestImageLimit {
  readonly maxImagesPerRequest?: number;
}

export declare function normalizeMaxImagesPerRequest(value: unknown): number | undefined;
export declare function knownMaxImagesPerRequestForBaseUrl(baseUrl: string | undefined): number | undefined;
export declare function resolveMaxImagesPerRequest(model: Model<Api> | undefined): number;

export interface RequestImageLimitResult {
  readonly messages: Message[];
  readonly omittedCount: number;
}

export declare function limitRequestImages(
  messages: readonly Message[],
  maxImages: number,
): RequestImageLimitResult;

export interface RequestImage {
  readonly key: string;
  readonly messageIndex: number;
  readonly blockIndex: number;
  readonly role: Message['role'];
  readonly base64Bytes: number;
  readonly mimeType?: string;
  readonly path?: string;
}

export declare function listRequestImages(messages: readonly AgentMessage[]): RequestImage[];

export declare function replaceRequestImages<T extends AgentMessage>(
  messages: readonly T[],
  replacement: (image: RequestImage) => string | undefined,
): T[];
