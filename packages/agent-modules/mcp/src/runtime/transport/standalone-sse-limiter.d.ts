export declare class StandaloneSseOriginLimiter {
  constructor(maxPerOrigin?: number);
  tryAcquire(origin: string): (() => void) | null;
  /**
   * Counts a `Last-Event-ID` stream resumption without rejecting it with 405:
   * resumed streams hold an open socket and must count toward `maxPerOrigin` so later
   * idle standalone listeners do not push the origin past its socket budget.
   */
  forceAcquire(origin: string): () => void;
  getActiveCount(origin: string): number;
}

export declare function createStandaloneSseLimitedFetch(fetchImpl: typeof fetch, limiter: StandaloneSseOriginLimiter): typeof fetch;
