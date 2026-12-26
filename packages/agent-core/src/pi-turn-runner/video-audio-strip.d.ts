import type { Api, Message, Model } from '@earendil-works/pi-ai';

export interface ModelAudioInput {
  readonly audioInput?: boolean;
}

export interface VideoAudioStripResult {
  readonly messages: Message[];
  readonly strippedCount: number;
  readonly keptMimeTypes: Record<string, number>;
}

export declare function stripVideoAudioForModel(
  messages: readonly Message[],
  model: Model<Api>,
): Promise<VideoAudioStripResult>;
