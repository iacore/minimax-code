import type { Api, ImageContent, Message, Model, TextContent } from '@earendil-works/pi-ai';

export interface ModelRequestMediaSupport {
  readonly supportsImageInput?: boolean;
  readonly supportsVideoInput?: boolean;
}

export interface RequestMediaSupport {
  readonly image: boolean;
  readonly video: boolean;
}

export declare function resolveRequestMediaSupport(model: Model<Api>): RequestMediaSupport;

export declare function projectUnsupportedMediaBlocks(
  message: Message,
  support: RequestMediaSupport,
): Message;
