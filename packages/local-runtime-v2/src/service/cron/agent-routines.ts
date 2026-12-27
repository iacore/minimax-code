import type { AppDb } from '../../infra/db/client.js';
import { sql } from '../../infra/db/sql.js';
import type { SchedulerJobSchedule } from '../../infra/db/schema/scheduler.js';
import type { CreateCronDefinitionCommand } from './contracts.js';

/** Rows per insert statement, well below SQLite's bound-variable limit. */
const CHUNK = 100;

export interface RoutineRow {
  readonly cronId: string;
  readonly schedulerId: string;
  readonly agentName: string;
  readonly name: string;
  readonly prompt: string;
  readonly targetSessionId: string | null;
  readonly revision: number;
  readonly deletedAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly project: string | null;
  readonly model: string | null;
  readonly sessionTargetMode: 'new' | 'sessionId';
}

export interface ScheduleRow {
  readonly schedulerId: string;
  readonly handlerKey: string;
  readonly scheduleJson: SchedulerJobSchedule;
  readonly runCount: number;
  readonly state: 'active' | 'completed' | 'expired' | 'cancelled';
  readonly nextRunAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly scheduleGeneration: number;
}

type ScheduleRowRaw = Omit<ScheduleRow, 'scheduleJson'> & { readonly scheduleJson: string };

export interface RunRow {
  readonly runId: string;
  readonly cronId: string;
  readonly schedulerTriggerId: string | null;
  readonly manualRequestId: string | null;
  readonly triggerSource: 'manual' | 'scheduled';
  readonly sessionId: string | null;
  readonly status: 'pending' | 'delivered' | 'failed';
  readonly createdAtMs: number;
  readonly executionClaimedAtMs: number | null;
  readonly deliveredAtMs: number | null;
  readonly failedAtMs: number | null;
  readonly errorCode: string | null;
  readonly error: string | null;
  readonly deliveryInputJson: string | null;
  readonly retryAtMs: number | null;
  readonly retryAttempt: number;
  readonly scheduledForMs: number | null;
}

const ROUTINE_COLUMNS = sql.literal(`
  cron_id AS cronId,
  scheduler_id AS schedulerId,
  agent_name AS agentName,
  name AS name,
  prompt AS prompt,
  target_session_id AS targetSessionId,
  revision AS revision,
  deleted_at_ms AS deletedAtMs,
  created_at_ms AS createdAtMs,
  updated_at_ms AS updatedAtMs,
  project AS project,
  model AS model,
  session_target_mode AS sessionTargetMode
`);

const SCHEDULE_COLUMNS = sql.literal(`
  scheduler_id AS schedulerId,
  handler_key AS handlerKey,
  schedule_json AS scheduleJson,
  run_count AS runCount,
  state AS state,
  next_run_at_ms AS nextRunAtMs,
  created_at_ms AS createdAtMs,
  updated_at_ms AS updatedAtMs,
  schedule_generation AS scheduleGeneration
`);

const RUN_COLUMNS = sql.literal(`
  run_id AS runId,
  cron_id AS cronId,
  scheduler_trigger_id AS schedulerTriggerId,
  manual_request_id AS manualRequestId,
  trigger_source AS triggerSource,
  session_id AS sessionId,
  status AS status,
  created_at_ms AS createdAtMs,
  execution_claimed_at_ms AS executionClaimedAtMs,
  delivered_at_ms AS deliveredAtMs,
  failed_at_ms AS failedAtMs,
  error_code AS errorCode,
  error AS error,
  delivery_input_json AS deliveryInputJson,
  retry_at_ms AS retryAtMs,
  retry_attempt AS retryAttempt,
  scheduled_for_ms AS scheduledForMs
`);

/**
 * One Agent's routines as a backup holds them: every definition, deleted ones included, the
 * scheduler jobs behind them and their runs. The keys are the backup's `data.json` keys.
 */
export interface AgentRoutineRows {
  readonly routines: RoutineRow[];
  readonly routineSchedules: ScheduleRow[];
  readonly runs: RunRow[];
}

/**
 * The Cron owner's part of resetting one Agent's work: what it backs up, clears and puts
 * back. Clearing joins the caller's shared-database transaction; deleting and recreating go
 * through the Cron service, so a schedule is cancelled or armed with its row.
 */
export interface AgentRoutines {
  snapshot(): AgentRoutineRows;
  /** Routines not deleted. */
  liveIds(): string[];
  /** Deletes these routines through the Cron service; returns 0 where the host has none. */
  delete(cronIds: readonly string[]): Promise<number>;
  /** Removes the Agent's definitions, runs and scheduler jobs inside `tx`. */
  clear(tx: AppDb): void;
  /**
   * Recreates each live routine of `rows` with its finished runs. Returns the names of the
   * routines it could not recreate: no Cron service, no scheduler job in the backup, or the
   * service refused.
   */
  restore(rows: Partial<AgentRoutineRows>, nowMs: number): Promise<{ skippedRoutines: string[] }>;
}

export function createAgentRoutines(options: {
  readonly db: AppDb;
  readonly agentName: string;
  /** Recreates a routine through the Cron service; absent where the host has no Cron owner. */
  readonly create?: (command: CreateCronDefinitionCommand) => Promise<{ cronId: string }>;
  /** Tombstones a routine and cancels its scheduler job; absent where the host has no Cron owner. */
  readonly remove?: (cronId: string) => Promise<void>;
}): AgentRoutines {
  const { db, agentName, create, remove } = options;
  const owned = sql`agent_name = ${agentName}`;
  return {
    snapshot: () => {
      const routines = db.all<RoutineRow>(
        sql`
          SELECT ${ROUTINE_COLUMNS}
          FROM local_runtime_v2_cron_definitions
          WHERE ${owned}
        `,
      );
      const ids = routines.map((row) => row.cronId);
      return {
        routines,
        routineSchedules: routines.length
          ? db
              .all<ScheduleRowRaw>(
                sql`
                  SELECT ${SCHEDULE_COLUMNS}
                  FROM local_runtime_v2_scheduler_jobs
                  WHERE ${sql.in(
                    'scheduler_id',
                    routines.map((row) => row.schedulerId),
                  )}
                `,
              )
              .map(parseScheduleRow)
          : [],
        runs: ids.length
          ? db.all<RunRow>(
              sql`
                SELECT ${RUN_COLUMNS}
                FROM local_runtime_v2_cron_runs
                WHERE ${sql.in('cron_id', ids)}
              `,
            )
          : [],
      };
    },
    liveIds: () =>
      db
        .all<{ cronId: string }>(
          sql`
            SELECT cron_id AS cronId
            FROM local_runtime_v2_cron_definitions
            WHERE ${owned} AND deleted_at_ms IS NULL
          `,
        )
        .map((row) => row.cronId),
    delete: async (cronIds) => {
      if (!remove) return 0;
      for (const cronId of cronIds) await remove(cronId);
      return cronIds.length;
    },
    clear: (tx) => {
      const routines = tx.all<RoutineRow>(
        sql`
          SELECT ${ROUTINE_COLUMNS}
          FROM local_runtime_v2_cron_definitions
          WHERE ${owned}
        `,
      );
      const ids = routines.map((row) => row.cronId);
      if (!ids.length) return;
      tx.run(sql`
        DELETE FROM local_runtime_v2_cron_runs WHERE ${sql.in('cron_id', ids)}
      `);
      tx.run(sql`
        DELETE FROM local_runtime_v2_cron_definitions WHERE ${sql.in('cron_id', ids)}
      `);
      tx.run(sql`
        DELETE FROM local_runtime_v2_scheduler_jobs
        WHERE ${sql.in(
          'scheduler_id',
          routines.map((row) => row.schedulerId),
        )}
      `);
    },
    restore: async (rows, nowMs) => {
      const skippedRoutines: string[] = [];
      for (const routine of rows.routines ?? []) {
        if (routine.deletedAtMs !== null) continue;
        if (!(await restoreRoutine(db, rows, routine, { create, nowMs })))
          skippedRoutines.push(routine.name);
      }
      return { skippedRoutines };
    },
  };
}

function parseScheduleRow(row: ScheduleRowRaw): ScheduleRow {
  return { ...row, scheduleJson: JSON.parse(row.scheduleJson) as SchedulerJobSchedule };
}

/** Recreates one routine and its finished runs; false when it could not be recreated. */
async function restoreRoutine(
  db: AppDb,
  rows: Partial<AgentRoutineRows>,
  routine: RoutineRow,
  {
    create,
    nowMs,
  }: {
    readonly create?: (command: CreateCronDefinitionCommand) => Promise<{ cronId: string }>;
    readonly nowMs: number;
  },
): Promise<boolean> {
  const job = rows.routineSchedules?.find((row) => row.schedulerId === routine.schedulerId);
  if (!create || !job) return false;
  let cronId: string;
  try {
    ({ cronId } = await create(routineCommand(routine, job, nowMs)));
  } catch {
    return false;
  }
  const runs = (rows.runs ?? [])
    .filter((run) => run.cronId === routine.cronId && run.status !== 'pending')
    .map((run) => ({ ...run, cronId }));
  for (let start = 0; start < runs.length; start += CHUNK)
    db.run(sql`
      INSERT INTO local_runtime_v2_cron_runs
      ${sql.insert(
        runs.slice(start, start + CHUNK).map((run) => ({
          run_id: run.runId,
          cron_id: run.cronId,
          scheduler_trigger_id: run.schedulerTriggerId ?? null,
          manual_request_id: run.manualRequestId ?? null,
          trigger_source: run.triggerSource,
          session_id: run.sessionId ?? null,
          status: run.status,
          created_at_ms: run.createdAtMs,
          execution_claimed_at_ms: run.executionClaimedAtMs ?? null,
          delivered_at_ms: run.deliveredAtMs ?? null,
          failed_at_ms: run.failedAtMs ?? null,
          error_code: run.errorCode ?? null,
          error: run.error ?? null,
          delivery_input_json: run.deliveryInputJson ?? null,
          retry_at_ms: run.retryAtMs ?? null,
          retry_attempt: run.retryAttempt ?? 0,
          scheduled_for_ms: run.scheduledForMs ?? null,
        })) as any,
      )}
      ON CONFLICT DO NOTHING
    `);
  return true;
}

/**
 * The create command for a backed-up routine. A recurring schedule keeps only the runs it
 * had left; a one-shot time that passed while the backup waited comes back disabled
 * instead of firing at once.
 */
function routineCommand(
  routine: RoutineRow,
  job: ScheduleRow,
  nowMs: number,
): CreateCronDefinitionCommand {
  const stored = job.scheduleJson;
  const schedule: CreateCronDefinitionCommand['schedule'] =
    stored.kind === 'once'
      ? { kind: 'once', runAtMs: stored.runAtMs }
      : {
          kind: 'recurring',
          expression: stored.expression,
          ...(stored.timezone === undefined ? {} : { timezone: stored.timezone }),
          ...(stored.maxRuns === undefined
            ? {}
            : { maxRuns: Math.max(1, stored.maxRuns - job.runCount) }),
        };
  const due = schedule.kind === 'once' && schedule.runAtMs <= nowMs;
  return {
    name: routine.name,
    agentName: routine.agentName,
    prompt: routine.prompt,
    schedule,
    enabled: job.state === 'active' && !due,
    sessionTarget:
      routine.sessionTargetMode === 'sessionId'
        ? {
            mode: 'sessionId',
            ...(routine.targetSessionId ? { sessionId: routine.targetSessionId } : {}),
          }
        : { mode: 'new' },
    project: routine.project,
    model: routine.model,
  };
}
