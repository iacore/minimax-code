import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import { CronRepositoryError } from '../errors.js';
import {
  type MarkCronRunFailedInput,
  type CronRun,
  type CronRunPageQuery,
  type CronRunRepository,
  type CronRunTriggerSource,
} from '../contracts.js';
import { changes, invalid, text, timestamp } from './definition.repository.js';
import { sequentialUuid } from '@mavis/shared/sequential-id';

interface CronRunRow {
  readonly runId: string;
  readonly cronId: string;
  readonly schedulerTriggerId: string | null;
  readonly manualRequestId: string | null;
  readonly triggerSource: string;
  readonly sessionId: string | null;
  readonly status: string;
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

export class SqliteCronRunRepository implements CronRunRepository {
  constructor(
    private readonly db: AppDb,
    private readonly generateId: () => string = sequentialUuid,
  ) {}

  insertPendingManualForDefinition(
    cronId: string,
    createdAtMs: number,
    requestId?: string,
  ): CronRun {
    const manualRunId = text(this.generateId(), 'runId');
    const manualRequestId = requestId === undefined ? null : text(requestId, 'requestId');
    const activeCronId = text(cronId, 'cronId');
    timestamp(createdAtMs, 'createdAtMs');
    const result = this.db.run(sql`
      INSERT INTO local_runtime_v2_cron_runs
        (run_id, cron_id, scheduler_trigger_id, manual_request_id, trigger_source, session_id,
         status, created_at_ms, execution_claimed_at_ms, delivered_at_ms, failed_at_ms,
         error_code, error)
      SELECT
        ${manualRunId}, cron_id, NULL, ${manualRequestId}, 'manual', NULL,
        'pending', ${createdAtMs}, NULL, NULL, NULL, NULL, NULL
      FROM local_runtime_v2_cron_definitions
      WHERE cron_id = ${activeCronId} AND deleted_at_ms IS NULL
    `);
    if (changes(result) !== 1) {
      throw new CronRepositoryError('CRON_NOT_FOUND', 'Cron definition not found');
    }
    return this.require(manualRunId);
  }

  insertPendingScheduled(cronId: string, schedulerTriggerId: string, createdAtMs: number): CronRun {
    text(cronId, 'cronId');
    text(schedulerTriggerId, 'schedulerTriggerId');
    const existing = this.getBySchedulerTriggerId(schedulerTriggerId);
    if (existing) {
      if (existing.cronId !== cronId || existing.triggerSource !== 'scheduled') {
        throw new CronRepositoryError(
          'CRON_CONFLICT',
          'Scheduler trigger is bound to another Cron run',
        );
      }
      return existing;
    }
    try {
      return this.insertPending({
        runId: this.generateId(),
        cronId,
        schedulerTriggerId,
        triggerSource: 'scheduled',
        createdAtMs,
      });
    } catch (error) {
      const raced = this.getBySchedulerTriggerId(schedulerTriggerId);
      if (raced?.cronId === cronId && raced.triggerSource === 'scheduled') return raced;
      throw error;
    }
  }

  get(runId: string): CronRun | undefined {
    text(runId, 'runId');
    const row = this.db.get<CronRunRow>(
      sql`
        SELECT ${RUN_COLUMNS}
        FROM local_runtime_v2_cron_runs
        WHERE run_id = ${runId}
      `,
    );
    return row ? mapRun(row) : undefined;
  }

  getByManualRequestId(requestId: string): CronRun | undefined {
    text(requestId, 'requestId');
    const row = this.db.get<CronRunRow>(
      sql`
        SELECT ${RUN_COLUMNS}
        FROM local_runtime_v2_cron_runs
        WHERE manual_request_id = ${requestId}
      `,
    );
    return row ? mapRun(row) : undefined;
  }

  getBySchedulerTriggerId(schedulerTriggerId: string): CronRun | undefined {
    text(schedulerTriggerId, 'schedulerTriggerId');
    const row = this.db.get<CronRunRow>(
      sql`
        SELECT ${RUN_COLUMNS}
        FROM local_runtime_v2_cron_runs
        WHERE scheduler_trigger_id = ${schedulerTriggerId}
      `,
    );
    return row ? mapRun(row) : undefined;
  }

  listPage(query: CronRunPageQuery): CronRun[] {
    text(query.cronId, 'cronId');
    if (!Number.isSafeInteger(query.take) || query.take <= 0) invalid('take is invalid');
    const filters: SqlFragment[] = [sql`cron_id = ${query.cronId}`];
    if (query.before) {
      timestamp(query.before.createdAtMs, 'before.createdAtMs');
      text(query.before.runId, 'before.runId');
      filters.push(
        sql`(created_at_ms < ${query.before.createdAtMs} OR (created_at_ms = ${query.before.createdAtMs} AND run_id < ${query.before.runId}))`,
      );
    }
    return this.db
      .all<CronRunRow>(
        sql`
          SELECT ${RUN_COLUMNS}
          FROM local_runtime_v2_cron_runs
          WHERE ${sql.and(filters)}
          ORDER BY created_at_ms DESC, run_id DESC
          LIMIT ${query.take}
        `,
      )
      .map(mapRun);
  }

  listPending(): CronRun[] {
    return this.db
      .all<CronRunRow>(
        sql`
          SELECT ${RUN_COLUMNS}
          FROM local_runtime_v2_cron_runs
          WHERE status = 'pending'
          ORDER BY created_at_ms ASC, run_id ASC
        `,
      )
      .map(mapRun);
  }

  hasPendingForCronId(cronId: string): boolean {
    text(cronId, 'cronId');
    return (
      this.db.get<{ present: number }>(
        sql`
          SELECT 1 AS present
          FROM local_runtime_v2_cron_runs
          WHERE cron_id = ${cronId} AND status = 'pending'
          LIMIT 1
        `,
      ) !== undefined
    );
  }

  claimExecution(runId: string, claimedAtMs: number): CronRun | undefined {
    text(runId, 'runId');
    timestamp(claimedAtMs, 'claimedAtMs');
    const result = this.db.run(sql`
      UPDATE local_runtime_v2_cron_runs
      SET execution_claimed_at_ms = ${claimedAtMs}
      WHERE run_id = ${runId} AND status = 'pending' AND execution_claimed_at_ms IS NULL
    `);
    return changes(result) === 1 ? this.require(runId) : undefined;
  }

  attachSession(runId: string, sessionId: string): boolean {
    text(runId, 'runId');
    text(sessionId, 'sessionId');
    const result = this.db.run(sql`
      UPDATE local_runtime_v2_cron_runs
      SET session_id = ${sessionId}
      WHERE run_id = ${runId}
        AND status = 'pending'
        AND session_id IS NULL
        AND execution_claimed_at_ms IS NOT NULL
    `);
    if (changes(result) === 1) return true;
    const current = this.get(runId);
    return (
      current?.status === 'pending' &&
      current.sessionId === sessionId &&
      current.executionClaimedAtMs !== undefined
    );
  }

  markDelivered(runId: string, deliveredAtMs: number): boolean {
    text(runId, 'runId');
    timestamp(deliveredAtMs, 'deliveredAtMs');
    const result = this.db.run(sql`
      UPDATE local_runtime_v2_cron_runs
      SET status = 'delivered', delivered_at_ms = ${deliveredAtMs}
      WHERE run_id = ${runId}
        AND status = 'pending'
        AND session_id IS NOT NULL
        AND execution_claimed_at_ms IS NOT NULL
    `);
    if (changes(result) === 1) return true;
    return sameTerminal(this.get(runId), 'delivered');
  }

  markFailed(input: MarkCronRunFailedInput): boolean {
    text(input.runId, 'runId');
    timestamp(input.failedAtMs, 'failedAtMs');
    text(input.errorCode, 'errorCode');
    const result = this.db.run(sql`
      UPDATE local_runtime_v2_cron_runs
      SET
        status = 'failed',
        failed_at_ms = ${input.failedAtMs},
        error_code = ${input.errorCode},
        error = ${input.error ?? null}
      WHERE run_id = ${input.runId}
        AND status = 'pending'
        AND execution_claimed_at_ms IS NOT NULL
    `);
    if (changes(result) === 1) return true;
    return sameTerminal(this.get(input.runId), 'failed');
  }

  deleteByCronId(cronId: string): number {
    text(cronId, 'cronId');
    return changes(
      this.db.run(sql`DELETE FROM local_runtime_v2_cron_runs WHERE cron_id = ${cronId}`),
    );
  }

  private insertPending(input: {
    readonly runId: string;
    readonly cronId: string;
    readonly schedulerTriggerId?: string;
    readonly requestId?: string;
    readonly triggerSource: CronRunTriggerSource;
    readonly createdAtMs: number;
  }): CronRun {
    const runId = text(input.runId, 'runId');
    const cronId = text(input.cronId, 'cronId');
    timestamp(input.createdAtMs, 'createdAtMs');
    this.db.run(sql`
      INSERT INTO local_runtime_v2_cron_runs
        (run_id, cron_id, scheduler_trigger_id, manual_request_id, trigger_source, session_id,
         status, created_at_ms, execution_claimed_at_ms, delivered_at_ms, failed_at_ms,
         error_code, error)
      VALUES
        (${runId}, ${cronId}, ${input.schedulerTriggerId ?? null}, ${input.requestId ?? null},
         ${input.triggerSource}, NULL, 'pending', ${input.createdAtMs}, NULL, NULL, NULL,
         NULL, NULL)
    `);
    return this.require(runId);
  }

  private require(runId: string): CronRun {
    const run = this.get(runId);
    if (!run) throw new CronRepositoryError('CRON_NOT_FOUND', 'Cron run not found');
    return run;
  }
}

function mapRun(row: CronRunRow): CronRun {
  const triggerSource = row.triggerSource as unknown;
  const status = row.status as unknown;
  if (triggerSource !== 'manual' && triggerSource !== 'scheduled') {
    throw new Error('Stored trigger is invalid');
  }
  if (status !== 'pending' && status !== 'delivered' && status !== 'failed') {
    throw new Error('Stored status is invalid');
  }
  return {
    runId: storedText(row.runId, 'runId'),
    cronId: storedText(row.cronId, 'cronId'),
    triggerSource,
    status,
    createdAtMs: storedTimestamp(row.createdAtMs, 'createdAtMs'),
    ...optionalRunFields(row),
  };
}

interface OptionalRunFields {
  schedulerTriggerId?: string;
  requestId?: string;
  sessionId?: string;
  executionClaimedAtMs?: number;
  deliveredAtMs?: number;
  failedAtMs?: number;
  errorCode?: string;
  error?: string;
}

function optionalRunFields(row: CronRunRow): OptionalRunFields {
  return {
    ...optionalRunIdentityFields(row),
    ...optionalRunClaimFields(row),
    ...optionalRunTerminalFields(row),
  };
}

function optionalRunIdentityFields(row: CronRunRow): OptionalRunFields {
  const fields: OptionalRunFields = {};
  if (row.schedulerTriggerId !== null) {
    fields.schedulerTriggerId = storedText(row.schedulerTriggerId, 'schedulerTriggerId');
  }
  if (row.manualRequestId !== null) {
    fields.requestId = storedText(row.manualRequestId, 'manualRequestId');
  }
  if (row.sessionId !== null) fields.sessionId = storedText(row.sessionId, 'sessionId');
  return fields;
}

function optionalRunClaimFields(row: CronRunRow): OptionalRunFields {
  const fields: OptionalRunFields = {};
  if (row.executionClaimedAtMs !== null) {
    fields.executionClaimedAtMs = storedTimestamp(row.executionClaimedAtMs, 'executionClaimedAtMs');
  }
  return fields;
}

function optionalRunTerminalFields(row: CronRunRow): OptionalRunFields {
  const fields: OptionalRunFields = {};
  if (row.deliveredAtMs !== null) {
    fields.deliveredAtMs = storedTimestamp(row.deliveredAtMs, 'deliveredAtMs');
  }
  if (row.failedAtMs !== null) {
    fields.failedAtMs = storedTimestamp(row.failedAtMs, 'failedAtMs');
  }
  if (row.errorCode !== null) fields.errorCode = storedText(row.errorCode, 'errorCode');
  if (row.error !== null) {
    if (typeof row.error !== 'string') throw new Error('Stored error is invalid');
    fields.error = row.error;
  }
  return fields;
}

function storedText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Stored ${field} is invalid`);
  }
  return value;
}

function storedTimestamp(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Stored ${field} is invalid`);
  }
  return value;
}

function sameTerminal(run: CronRun | undefined, status: 'delivered' | 'failed'): boolean {
  return run?.status === status;
}
