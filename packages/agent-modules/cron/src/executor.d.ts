import type { BusyQueueDrainResult } from './busy-queue.js';
import type { CronDeliveryTarget, CronTriggerSource } from './registry.js';
import type {
  AgentSpawnerPort,
  ChannelDeliveryPort,
  CronEventBusPort,
  CronSessionBridgePort,
  CronStorePort,
  MessageQueuePort,
  SessionLifecyclePort,
} from './host-ports.js';
import type { CronHostUtils } from './host-utils.js';
import type { CronTaskState } from './types.js';

export interface ExecuteResult {
  executed: boolean;
  reason?: string;
  sessionId?: string;
  queuedSend?: Promise<BusyQueueDrainResult>;
}

export declare class CronExecutor {
  constructor(
    sessionBridge: CronSessionBridgePort,
    eventBus?: CronEventBusPort,
    cronHost?: CronHostUtils,
  );
  cancelQueuedCron(agentName: string, cronName: string): number;
  execute(
    state: CronTaskState,
    options?: {
      force?: boolean;
      /** @deprecated Trigger dimensions are recorded by CronRegistry. */
      triggerSource?: CronTriggerSource;
      /** @deprecated Trigger dimensions are recorded by CronRegistry. */
      deliveryTarget?: CronDeliveryTarget;
    },
  ): Promise<ExecuteResult>;
  /**
   * Public retention entry point for a single cron task. Source of truth is the
   * persisted `<cronName>.sessions.json` — runtime in-memory state plays no part.
   */
  cleanupCronSessions(agentName: string, cronName: string): Promise<void>;
  /**
   * Walk every cron loaded by the store and run cleanup for each one in
   * `session.mode === 'new'`. Triggered at daemon startup and on every
   * `session.finish`.
   */
  cleanupAllCronSessions(): Promise<void>;
  /**
   * Delete all cron-created sessions before a cron task is deleted.
   */
  cleanupSessionsOnDelete(agentName: string, cronName: string): Promise<void>;
  /**
   * Delete orphan cron sessions at startup — sessions whose purpose matches
   * `cron:<agentName>:<cronName>` but whose corresponding cron task no longer
   * exists.
   *
   * @param aliveTaskKeys Set of `agentName:cronName` keys for currently
   *   registered cron tasks.
   */
  cleanupOrphanCronSessions(aliveTaskKeys: Set<string>): Promise<void>;
}
