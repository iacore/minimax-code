/**
 * Cron config schemas + types — canonical location.
 *
 * Schemas live in agent-core so cron orchestration logic can validate
 * inputs without crossing the package boundary. Daemon's
 * `store/types.ts` re-exports these names for backward compatibility
 * with API schemas, store impls, and existing tests.
 */

import { Effect, Schema, SchemaGetter } from 'effect';

const nonEmptyString = Schema.String.check(Schema.isMinLength(1));
const positiveInteger = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0));
const keepSessionsSchema = Schema.optional(Schema.NullOr(positiveInteger));

export const ActiveHoursSchema = Schema.Struct({
  start: Schema.String.check(Schema.isPattern(/^\d{2}:\d{2}$/, { message: 'Must be HH:MM format' })),
  end: Schema.String.check(Schema.isPattern(/^\d{2}:\d{2}$/, { message: 'Must be HH:MM format' })),
});

/**
 * Canonical session config schema for **input surfaces** (HTTP API request
 * bodies, CLI parsing). The legacy 'main' alias is rejected here per
 * session-rename narrowing — clients must send 'root'.
 *
 * For reading legacy on-disk cron `.md` files written before the rename,
 * use `StoredSessionConfigSchema` below, which still accepts 'main' and
 * normalizes it to 'root'.
 */
export const SessionConfigSchema = Schema.Union([
  Schema.Struct({ mode: Schema.Literal('root') }),
  Schema.Struct({ mode: Schema.Literal('sessionId'), sessionId: nonEmptyString }),
  Schema.Struct({
    mode: Schema.Literal('new'),
    /**
     * How many completed sessions to keep visible per cron task.
     * - undefined (omitted): use default (3)
     * - null: keep all sessions (no archiving)
     * - number >= 1: keep N most recent sessions, archive older ones
     */
    keepSessions: keepSessionsSchema,
  }),
]);

/**
 * Storage-side schema: same as input, but additionally accepts the legacy
 * `mode: 'main'` alias and normalizes it to `mode: 'root'` after parse.
 * Used only for reading legacy on-disk cron `.md` files written before the
 * session-rename. Writers always emit canonical `mode: 'root'`.
 */
export const StoredSessionConfigSchema = Schema.Union([
  Schema.Struct({ mode: Schema.Literal('root') }),
  Schema.Struct({ mode: Schema.Literal('main') }), // legacy on-disk alias, normalized below
  Schema.Struct({ mode: Schema.Literal('sessionId'), sessionId: nonEmptyString }),
  Schema.Struct({
    mode: Schema.Literal('new'),
    keepSessions: keepSessionsSchema,
  }),
]).pipe(
  Schema.decodeTo(SessionConfigSchema, {
    decode: SchemaGetter.transform((parsed) =>
      parsed.mode === 'main' ? { mode: 'root' as const } : parsed,
    ),
    encode: SchemaGetter.passthrough(),
  }),
);

export const DeliveryConfigSchema = Schema.optional(
  Schema.Struct({
    /** Channel client name to deliver to (e.g., 'my-feishu-bot'). */
    channel: nonEmptyString,
    /** Target chat ID within the channel. */
    chatId: nonEmptyString,
  }),
);

export type DeliveryConfig = Schema.Schema.Type<typeof DeliveryConfigSchema>;

/**
 * Frontmatter-only schema for the new `.md` cron format.
 * The `prompt` field lives in the markdown body, not in frontmatter.
 *
 * Uses `StoredSessionConfigSchema` so that legacy on-disk files written
 * with `session.mode: 'main'` still parse — the schema transforms 'main'
 * to canonical 'root' at parse time. Writers always emit canonical 'root'.
 */
export const CronFrontmatterSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  disabled: Schema.Boolean.pipe(Schema.withDecodingDefaultType(Effect.succeed(false))),
  schedule: nonEmptyString,
  scheduleType: Schema.Literals(['cron', 'once']).pipe(
    Schema.withDecodingDefaultType(Effect.succeed('cron' as const)),
  ),
  runAtMs: Schema.optional(positiveInteger),
  deleteAfterRun: Schema.optional(Schema.Boolean),
  timezone: Schema.optional(Schema.String),
  activeHours: Schema.optional(ActiveHoursSchema),
  session: StoredSessionConfigSchema.pipe(
    Schema.withDecodingDefaultType(Effect.succeed({ mode: 'new' } as const)),
  ),
  /** @deprecated Legacy IM auto-delivery preference; never writes to Root. */
  report_to_root: Schema.optional(Schema.Boolean),
  /** @deprecated Legacy IM auto-delivery preference; never writes to Root. */
  report_to_main: Schema.optional(Schema.Boolean),
});

export const CronConfigSchema = Schema.Struct({
  disabled: Schema.Boolean.pipe(Schema.withDecodingDefaultType(Effect.succeed(false))),
  schedule: nonEmptyString,
  scheduleType: Schema.Literals(['cron', 'once']).pipe(
    Schema.withDecodingDefaultType(Effect.succeed('cron' as const)),
  ),
  runAtMs: Schema.optional(positiveInteger),
  deleteAfterRun: Schema.optional(Schema.Boolean),
  timezone: Schema.optional(Schema.String),
  activeHours: Schema.optional(ActiveHoursSchema),
  prompt: nonEmptyString,
  session: StoredSessionConfigSchema.pipe(
    Schema.withDecodingDefaultType(Effect.succeed({ mode: 'new' } as const)),
  ),
  delivery: DeliveryConfigSchema,
  /** @deprecated Legacy IM auto-delivery preference; never writes to Root. */
  report_to_root: Schema.optional(Schema.Boolean),
  /** @deprecated Legacy IM auto-delivery preference; never writes to Root. */
  report_to_main: Schema.optional(Schema.Boolean),
});

export type CronFrontmatter = Schema.Schema.Type<typeof CronFrontmatterSchema>;
export type CronConfig = Schema.Schema.Type<typeof CronConfigSchema>;
export type SessionConfig = Schema.Schema.Type<typeof SessionConfigSchema>;
export type ActiveHoursConfig = Schema.Schema.Type<typeof ActiveHoursSchema>;

export type CronConfigUpdate = Partial<{
  disabled: boolean;
  schedule: string;
  scheduleType: 'cron' | 'once';
  runAtMs: number | null;
  deleteAfterRun: boolean | null;
  timezone: string | null;
  activeHours: ActiveHoursConfig | null;
  prompt: string;
  session: SessionConfig;
  delivery: DeliveryConfig | null;
  /** @deprecated Legacy IM auto-delivery preference; never writes to Root. */
  report_to_root: boolean | null;
  /** @deprecated Legacy IM auto-delivery preference; never writes to Root. */
  report_to_main: boolean | null;
}>;

/**
 * Normalize a SessionConfig.
 *
 * Post session-rename narrowing: this is an identity function. Both
 * `SessionConfigSchema` (input) and `StoredSessionConfigSchema` (storage,
 * via `.transform()`) already produce a `SessionConfig` whose `mode` is
 * never 'main'. Kept as a thin helper for callers that want a clear
 * "I assume this is normalized" assertion site.
 */
export function normalizeSessionConfig(cfg: SessionConfig): SessionConfig {
  return cfg;
}

/**
 * Read the retired root-report flag from legacy config. The executor uses it
 * only to preserve existing bound-channel auto-delivery opt-in/opt-out state.
 */
export function resolveReportToRoot(cfg: {
  report_to_root?: boolean | null;
  report_to_main?: boolean | null;
}): boolean | null | undefined {
  if (cfg.report_to_root !== undefined) return cfg.report_to_root;
  return cfg.report_to_main;
}

// ─── Runtime task state types (consumed by registry + executor) ──────────

export type CronExecutionStatus = 'idle' | 'running' | 'skipped';

export interface CronTaskState {
  agentName: string;
  cronName: string;
  config: CronConfig;
  /**
   * Stable cron identifier minted/persisted by the store, aligning the local
   * runtime with the archon_biz cron contract (mutations key on cron_id).
   * Optional so hosts/stores that do not persist a cron_id yet still satisfy
   * the type; the engine continues to key on (agentName, cronName).
   */
  cronId?: string;
  enabled: boolean;
  /** Unix-ms timestamp of the last run, or null if never run. */
  lastRun: number | null;
  lastResult: 'success' | 'error' | 'skipped' | null;
  lastError: string | null;
  /** Unix-ms timestamp of the next scheduled run, or null. */
  nextRun: number | null;
  status: CronExecutionStatus;
}

export interface CronTaskResponse {
  cronName: string;
  agentName: string;
  /**
   * Stable cron identifier (cron_id). Optional until every store/host
   * persists it; surfaced for observability and to let Step 2 address crons
   * by id without changing engine key control here.
   */
  cronId?: string;
  schedule: string;
  scheduleType?: 'cron' | 'once';
  runAtMs?: number;
  deleteAfterRun?: boolean;
  timezone: string | undefined;
  enabled: boolean;
  prompt: string;
  session: SessionConfig;
  delivery: DeliveryConfig | undefined;
  /** Retired compatibility field; current hosts return false. */
  reportToRoot: boolean;
  /** @deprecated Retired compatibility alias; current hosts return false. */
  reportToMain: boolean;
  activeHours: ActiveHoursConfig | undefined;
  status: CronExecutionStatus;
  /** Unix-ms timestamp of the last run, or null if never run. */
  lastRun: number | null;
  lastResult: string | null;
  lastError: string | null;
  /** Unix-ms timestamp of the next scheduled run, or null. */
  nextRun: number | null;
}
