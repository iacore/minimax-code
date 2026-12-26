export declare const QUEUED_USER_MESSAGE_TAG: 'queued-user-message';
export interface QueuedMessageMetadata {
  source?: string;
  itemId?: string;
  enqueuedAtMs?: number;
}
export declare function escapeQueuedUserMessageTags(text: string): string;
export declare function wrapQueuedMessageText(text: string, metadata?: QueuedMessageMetadata): string;
export declare function wrapQueuedMessageBatch(items: Array<{ text: string; metadata?: QueuedMessageMetadata }>): string;
