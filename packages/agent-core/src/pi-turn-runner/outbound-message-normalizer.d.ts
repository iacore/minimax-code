import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Message, Model, TextContent } from '@earendil-works/pi-ai';

export declare function projectAgentMessagesForModel(
  messages: readonly AgentMessage[],
  targetModel: Model<Api>,
): {
  messages: Message[];
  removedCount: number;
  undeterminedImageMimeTypes: Record<string, number>;
  omittedImageCount: number;
};

export declare function immediateSendBatchId(message: AgentMessage): string | undefined;

export declare function removeOrphanToolResults(messages: Message[]): {
  messages: Message[];
  removedCount: number;
};

export declare function normalizeOutboundMessagesForModel(
  messages: Message[],
  targetModel: Model<Api>,
): Message[];

export declare function thinkingToPortableText(block: {
  readonly redacted?: boolean;
  readonly thinking?: string;
}): TextContent[];

export declare function findDegenerateImageReason(
  data: unknown,
  mimeType?: unknown,
): string | undefined;
