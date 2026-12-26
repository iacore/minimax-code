export declare const TTL_MS: number;

export type BusyQueueDrainResult = 'sent' | 'expired' | 'removed' | 'replaced' | 'failed';

export interface QueuedEntry {
  sendFn: () => Promise<void>;
  enqueuedAt: number;
  agentName: string;
  cronName: string;
  sessionId: string;
  resolveDrain: (result: BusyQueueDrainResult) => void;
}

export declare class BusyQueue {
  /**
   * Enqueue a send function for a busy session.
   * Latest-wins: replaces any existing entry for the same sessionId+cronName.
   */
  enqueue(sessionId: string, cronName: string, sendFn: () => Promise<void>): Promise<BusyQueueDrainResult>;
  enqueue(sessionId: string, agentName: string, cronName: string, sendFn: () => Promise<void>): Promise<BusyQueueDrainResult>;
  /**
   * Drop queued messages for a deleted cron task.
   */
  removeCron(agentName: string, cronName: string): number;
  /**
   * Drain all queued entries for a session.
   */
  drain(sessionId: string): Promise<void>;
  size(): number;
  getQueuedCount(sessionId: string): number;
}
