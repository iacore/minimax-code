import type {
  AgentSpawnerPort,
  ChannelDeliveryPort,
  MessageQueuePort,
  SessionLifecyclePort,
  CronStorePort,
} from './host-ports.js';

// ─── Cron-owned cross-cutting helpers ─────────────────────────────────

export interface RequestContext {
  traceId: string;
  callerAgent?: string;
  callerSession?: string;
  locale?: string;
}

export interface Logger {
  trace(arg: unknown, msg?: string, ...args: unknown[]): void;
  debug(arg: unknown, msg?: string, ...args: unknown[]): void;
  info(arg: unknown, msg?: string, ...args: unknown[]): void;
  warn(arg: unknown, msg?: string, ...args: unknown[]): void;
  error(arg: unknown, msg?: string, ...args: unknown[]): void;
  fatal(arg: unknown, msg?: string, ...args: unknown[]): void;
  child(bindings: Record<string, unknown>): Logger;
}

export declare const logger: Logger;
export declare function backgroundCtx(): RequestContext;

export type MetricsTags = Record<string, string>;

export interface MetricsReporter {
  incr(name: string, tags?: MetricsTags): void;
  gauge(name: string, value: number, tags?: MetricsTags): void;
  latency(name: string, durationMs: number, tags?: MetricsTags): void;
}

export declare function getMetricsReporter(): MetricsReporter;

export interface AppErrorConstructor {
  new (
    message: string,
    code: string,
    statusCode?: number,
    options?: ErrorOptions,
  ): Error & {
    code: string;
    statusCode: number;
  };
}

export declare const AppError: AppErrorConstructor;

export interface CronDatetimeHelpers {
  nowMs(): number;
  formatLocalMonthDayTime(ts: number | Date): string;
}

export declare function nowMs(): number;
export declare function formatLocalMonthDayTime(ts: number | Date): string;

// ─── Cron-specific port slots ────────────────────────────────────────────

export declare function getCronStore(): CronStorePort;
export declare function getSessionLifecycle(): SessionLifecyclePort;
export declare function getAgentSpawner(): AgentSpawnerPort;
export declare function getChannelDelivery(): ChannelDeliveryPort | undefined;
export declare function getMessageQueue(): MessageQueuePort | undefined;

// ─── Configuration entry point ───────────────────────────────────────────

export interface CronHostUtils {
  /** REQUIRED: persistent cron config + history store. */
  cronStore?: CronStorePort;
  /** REQUIRED: session lookup / archive / delete used during cron runs. */
  sessionLifecycle?: SessionLifecyclePort;
  /** REQUIRED for `session.mode === 'new'` cron tasks. */
  agentSpawner?: AgentSpawnerPort;
  /** OPTIONAL: channel delivery target for cron output (skipped if absent). */
  channelDelivery?: ChannelDeliveryPort;
  /** OPTIONAL: bounded-concurrency lane queue (immediate dispatch if absent). */
  messageQueue?: MessageQueuePort;
  logger?: Logger;
  /** OPTIONAL: host metrics reporter for cron internals. */
  metricsReporter?: MetricsReporter;
  /** OPTIONAL: request context factory for background cron work. */
  backgroundCtx?: () => RequestContext;
  /** OPTIONAL: host-compatible AppError implementation. */
  appError?: AppErrorConstructor;
  /** OPTIONAL: host datetime helpers. */
  datetimeHelpers?: Partial<CronDatetimeHelpers>;
}

export declare function configureCronHost(opts: CronHostUtils): void;
export declare function resetCronHostForTesting(): void;
