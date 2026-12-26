export interface QueuedItemSourceLike {
  source?: string;
  origin?: unknown;
  inboundContext?: unknown;
}
export interface AggregatedQueuedSource {
  source: string;
  origin?: unknown;
  inboundContext?: unknown;
}
export declare function isChannelSource(source: string | undefined): boolean;
export declare function aggregateQueuedSource(items: ReadonlyArray<QueuedItemSourceLike>, fallbackSource?: string): AggregatedQueuedSource;
