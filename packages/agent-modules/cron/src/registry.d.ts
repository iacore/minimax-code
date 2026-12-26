import type { CronEventBusPort, CronSessionRecord } from './host-ports.js';
import type { CronHostUtils } from './host-utils.js';
import type { CronExecutor, ExecuteResult } from './executor.js';
import type { CronConfig, CronTaskState, CronConfigUpdate } from './types.js';

/** Bounded origin of a cron config mutation. Keep this low-cardinality. */
export type CronMutationSource = 'ui' | 'agent_tool' | 'http_api' | 'system';

/** Bounded origin of a cron trigger attempt. */
export type CronTriggerSource = 'schedule' | 'ui' | 'agent_tool' | 'http_api' | 'system';

/** Semantic delivery target. Never put the concrete session id into metrics labels. */
export type CronDeliveryTarget = 'new' | 'root' | 'me' | 'session_id';

export interface CronMutationMetricsContext {
  mutationSource?: CronMutationSource;
  deliveryTarget?: CronDeliveryTarget;
}

export interface CronTriggerMetricsContext {
  triggerSource?: CronTriggerSource;
  deliveryTarget?: CronDeliveryTarget;
}

export interface CronRegistryOptions {
  /**
   * Unreference Croner timers so short-lived embedded hosts can finish after
   * serving a one-shot request. Long-lived daemon hosts keep the default false.
   */
  unrefTimers?: boolean;
  scheduler: CronSchedulerPort;
  cronHost?: CronHostUtils;
}

export interface CronRegistryStartOptions {
  /**
   * Whether tasks restored from disk may execute immediately. A quarantined
   * clone still registers tasks for inspection and later user mutations.
   */
  restoredTaskExecution?: 'enabled' | 'quarantined';
}

export interface CronJobPort {
  nextRun(): Date | null;
  stop(): void;
}

export interface CronSchedulerPort {
  createJob(
    config: CronConfig,
    options: { unref?: boolean | undefined },
    onTick: () => void,
  ): CronJobPort;
  assertSchedulable(config: CronConfig): void;
}

export declare class CronRegistry {
  constructor(
    executor: CronExecutor,
    eventBus: CronEventBusPort | undefined,
    options: CronRegistryOptions,
  );
  constructor(
    executor: CronExecutor,
    eventBus?: CronEventBusPort,
    options?: Partial<CronRegistryOptions>,
  );

  /** Scan disk, register all cron jobs. Called once at startup. */
  start(startOptions?: CronRegistryStartOptions): Promise<void>;
  stop(): void;
  listTasks(agentName: string): CronTaskState[];
  getTask(agentName: string, cronName: string): CronTaskState | undefined;
  /** Trigger a task immediately (manual trigger via API). */
  triggerTask(agentName: string, cronName: string, context?: CronTriggerMetricsContext): Promise<ExecuteResult>;
  /**
   * Update cron task configuration — persists to config.yaml and updates in-memory state.
   * If schedule or timezone changed, recreates the Cron job (new job created before old one stopped).
   */
  updateConfig(
    agentName: string,
    cronName: string,
    update: CronConfigUpdate,
    context?: CronMutationMetricsContext,
  ): Promise<CronTaskState | undefined>;
  createTask(
    agentName: string,
    cronName: string,
    config: CronConfig,
    context?: CronMutationMetricsContext,
  ): Promise<CronTaskState>;
  /** Delete a cron task — stops the job and removes from disk. */
  deleteTask(agentName: string, cronName: string, context?: CronMutationMetricsContext): Promise<boolean>;
  /** Get session run history for a cron task (oldest-first). */
  getSessionHistory(agentName: string, cronName: string): Promise<CronSessionRecord[]>;
  listAllTasks(): CronTaskState[];
  setGlobalEnabled(enabled: boolean): void;
  isGlobalEnabled(): boolean;
  /**
   * Register cron tasks from a harness's crons directory.
   */
  registerHarnessCrons(harnessName: string, agentNameList: string[]): Promise<string[]>;
  /**
   * Remove all cron tasks registered by a specific harness.
   * Delegates symlink cleanup to CronStore, then stops in-memory timers.
   */
  unregisterHarnessCrons(harnessName: string): Promise<string[]>;
}
