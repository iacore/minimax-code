import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import { CronRepositoryError } from '../errors.js';
import {
  type CronDefinitionPatch,
  type CronDefinitionPageQuery,
  type CronDefinitionRecord,
  type CronDefinitionRepository,
  type CronSessionTarget,
  type NewCronDefinitionRecord,
} from '../contracts.js';
import { sequentialUuid } from '@mavis/shared/sequential-id';

interface CronDefinitionRow {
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
  readonly sessionTargetMode: string;
}

const DEFINITION_COLUMNS = sql.literal(`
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

export class SqliteCronDefinitionRepository implements CronDefinitionRepository {
  constructor(
    private readonly db: AppDb,
    private readonly generateId: () => string = sequentialUuid,
  ) {}

  insert(input: NewCronDefinitionRecord): CronDefinitionRecord {
    const cronId = text(input.cronId ?? this.generateId(), 'cronId');
    const schedulerId = text(input.schedulerId, 'schedulerId');
    const agentName = text(input.agentName, 'agentName');
    const name = text(input.name, 'name');
    const prompt = text(input.prompt, 'prompt');
    const storedTarget = toStoredSessionTarget(input.sessionTarget);
    timestamp(input.createdAtMs, 'createdAtMs');
    try {
      this.db.run(sql`
        INSERT INTO local_runtime_v2_cron_definitions
          (cron_id, scheduler_id, agent_name, name, prompt, session_target_mode,
           target_session_id, project, model, revision, deleted_at_ms, created_at_ms, updated_at_ms)
        VALUES
          (${cronId}, ${schedulerId}, ${agentName}, ${name}, ${prompt}, ${storedTarget.mode},
           ${storedTarget.sessionId}, ${optionalText(input.project)}, ${optionalText(input.model)},
           0, NULL, ${input.createdAtMs}, ${input.createdAtMs})
      `);
    } catch (error) {
      if (sqliteConstraint(error)) {
        throw new CronRepositoryError('CRON_CONFLICT', 'Cron definition identity already exists');
      }
      throw error;
    }
    return this.require(cronId);
  }

  get(cronId: string, includeDeleted = false): CronDefinitionRecord | undefined {
    text(cronId, 'cronId');
    const where = includeDeleted
      ? sql`cron_id = ${cronId}`
      : sql`cron_id = ${cronId} AND deleted_at_ms IS NULL`;
    const row = this.db.get<CronDefinitionRow>(
      sql`
        SELECT ${DEFINITION_COLUMNS}
        FROM local_runtime_v2_cron_definitions
        WHERE ${where}
      `,
    );
    return row ? mapDefinition(row) : undefined;
  }

  getBySchedulerId(schedulerId: string, includeDeleted = false): CronDefinitionRecord | undefined {
    text(schedulerId, 'schedulerId');
    const where = includeDeleted
      ? sql`scheduler_id = ${schedulerId}`
      : sql`scheduler_id = ${schedulerId} AND deleted_at_ms IS NULL`;
    const row = this.db.get<CronDefinitionRow>(
      sql`
        SELECT ${DEFINITION_COLUMNS}
        FROM local_runtime_v2_cron_definitions
        WHERE ${where}
      `,
    );
    return row ? mapDefinition(row) : undefined;
  }

  listPage(query: CronDefinitionPageQuery): CronDefinitionRecord[] {
    if (!Number.isSafeInteger(query.take) || query.take <= 0) invalid('take is invalid');
    const filters: SqlFragment[] = [];
    if (!query.includeDeleted) filters.push(sql`deleted_at_ms IS NULL`);
    if (query.agentName !== undefined) {
      filters.push(sql`agent_name = ${text(query.agentName, 'agentName')}`);
    }
    if (query.before) {
      timestamp(query.before.createdAtMs, 'before.createdAtMs');
      text(query.before.cronId, 'before.cronId');
      filters.push(
        sql`(created_at_ms < ${query.before.createdAtMs} OR (created_at_ms = ${query.before.createdAtMs} AND cron_id < ${query.before.cronId}))`,
      );
    }
    return this.db
      .all<CronDefinitionRow>(
        sql`
          SELECT ${DEFINITION_COLUMNS}
          FROM local_runtime_v2_cron_definitions
          WHERE ${sql.and(filters)}
          ORDER BY created_at_ms DESC, cron_id DESC
          LIMIT ${query.take}
        `,
      )
      .map(mapDefinition);
  }

  update(
    cronId: string,
    expectedRevision: number,
    patch: CronDefinitionPatch,
    nowMs: number,
  ): CronDefinitionRecord {
    const current = this.requireExpected(cronId, expectedRevision);
    timestamp(nowMs, 'nowMs');
    if (isEmptyDefinitionPatch(patch)) return current;
    const values = definitionUpdateValues(current, patch, nowMs);
    let result: unknown;
    try {
      result = this.db.run(sql`
        UPDATE local_runtime_v2_cron_definitions
        SET
          name = ${values.name},
          prompt = ${values.prompt},
          session_target_mode = ${values.sessionTargetMode},
          target_session_id = ${values.targetSessionId},
          model = ${values.model},
          project = ${values.project},
          revision = revision + 1,
          updated_at_ms = ${values.updatedAtMs}
        WHERE cron_id = ${cronId}
          AND revision = ${expectedRevision}
          AND deleted_at_ms IS NULL
      `);
    } catch (error) {
      throwDefinitionWriteError(error);
    }
    this.assertChanged(result, cronId, expectedRevision);
    return this.require(cronId);
  }

  bindPendingTargetSession(cronId: string, sessionId: string, nowMs: number): CronDefinitionRecord {
    const activeCronId = text(cronId, 'cronId');
    const targetSessionId = text(sessionId, 'sessionId');
    timestamp(nowMs, 'nowMs');
    const result = this.db.run(sql`
      UPDATE local_runtime_v2_cron_definitions
      SET target_session_id = ${targetSessionId}, revision = revision + 1, updated_at_ms = ${nowMs}
      WHERE cron_id = ${activeCronId}
        AND session_target_mode = 'sessionId'
        AND target_session_id IS NULL
        AND deleted_at_ms IS NULL
    `);
    if (changes(result) === 1) return this.require(activeCronId);
    const current = this.get(activeCronId);
    if (!current) throw new CronRepositoryError('CRON_NOT_FOUND', 'Cron definition not found');
    if (current.sessionTarget.mode === 'sessionId' && current.sessionTarget.sessionId) return current;
    throw new CronRepositoryError('CRON_INVALID_STATE', 'Cron session target is not pending');
  }

  tombstone(cronId: string, expectedRevision: number, nowMs: number): CronDefinitionRecord {
    this.requireExpected(cronId, expectedRevision);
    timestamp(nowMs, 'nowMs');
    const result = this.db.run(sql`
      UPDATE local_runtime_v2_cron_definitions
      SET deleted_at_ms = ${nowMs}, revision = revision + 1, updated_at_ms = ${nowMs}
      WHERE cron_id = ${cronId}
        AND revision = ${expectedRevision}
        AND deleted_at_ms IS NULL
    `);
    this.assertChanged(result, cronId, expectedRevision);
    return this.require(cronId, true);
  }

  hardDelete(cronId: string): boolean {
    text(cronId, 'cronId');
    return (
      changes(this.db.run(sql`DELETE FROM local_runtime_v2_cron_definitions WHERE cron_id = ${cronId}`)) === 1
    );
  }

  private require(cronId: string, includeDeleted = false): CronDefinitionRecord {
    const value = this.get(cronId, includeDeleted);
    if (!value) throw new CronRepositoryError('CRON_NOT_FOUND', 'Cron definition not found');
    return value;
  }

  private requireExpected(cronId: string, revision: number): CronDefinitionRecord {
    if (!Number.isSafeInteger(revision) || revision < 0) invalid('expectedRevision is invalid');
    const current = this.require(cronId);
    if (current.revision !== revision) {
      throw new CronRepositoryError('CRON_REVISION_CONFLICT', 'Cron definition revision changed');
    }
    return current;
  }

  private assertChanged(result: unknown, cronId: string, revision: number): void {
    if (changes(result) === 1) return;
    const current = this.get(cronId, true);
    if (!current) throw new CronRepositoryError('CRON_NOT_FOUND', 'Cron definition not found');
    if (current.revision !== revision) {
      throw new CronRepositoryError('CRON_REVISION_CONFLICT', 'Cron definition revision changed');
    }
    throw new CronRepositoryError('CRON_INVALID_STATE', 'Cron definition state changed');
  }
}

function isEmptyDefinitionPatch(patch: CronDefinitionPatch): boolean {
  return (
    patch.name === undefined &&
    patch.prompt === undefined &&
    patch.sessionTarget === undefined &&
    patch.model === undefined &&
    patch.project === undefined
  );
}

function definitionUpdateValues(
  current: CronDefinitionRecord,
  patch: CronDefinitionPatch,
  nowMs: number,
) {
  const storedTarget = resolveStoredSessionTarget(current, patch);
  return {
    name: patch.name === undefined ? current.name : text(patch.name, 'name'),
    prompt: patch.prompt === undefined ? current.prompt : text(patch.prompt, 'prompt'),
    sessionTargetMode: storedTarget.mode,
    targetSessionId: storedTarget.sessionId,
    model: patch.model === undefined ? current.model : optionalText(patch.model),
    project: patch.project === undefined ? current.project : optionalText(patch.project),
    updatedAtMs: nowMs,
  };
}

function throwDefinitionWriteError(error: unknown): never {
  if (sqliteConstraint(error)) {
    throw new CronRepositoryError('CRON_CONFLICT', 'Cron definition identity already exists');
  }
  throw error;
}

function resolveStoredSessionTarget(
  current: CronDefinitionRecord,
  patch: CronDefinitionPatch,
): StoredSessionTarget {
  if (patch.sessionTarget === undefined) return toStoredSessionTarget(current.sessionTarget);
  return toStoredSessionTarget(patch.sessionTarget);
}

interface StoredSessionTarget {
  readonly mode: 'new' | 'sessionId';
  readonly sessionId: string | null;
}

function toStoredSessionTarget(target: CronSessionTarget): StoredSessionTarget {
  if (target.mode === 'new') return { mode: 'new', sessionId: null };
  return {
    mode: 'sessionId',
    sessionId:
      target.sessionId === undefined ? null : text(target.sessionId, 'sessionTarget.sessionId'),
  };
}

function mapDefinition(row: CronDefinitionRow): CronDefinitionRecord {
  return {
    cronId: row.cronId,
    schedulerId: row.schedulerId,
    agentName: row.agentName,
    name: row.name,
    prompt: row.prompt,
    sessionTarget: mapStoredSessionTarget(row.sessionTargetMode, row.targetSessionId),
    project: row.project,
    model: row.model,
    revision: row.revision,
    ...(row.deletedAtMs === null ? {} : { deletedAtMs: row.deletedAtMs }),
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  };
}

function mapStoredSessionTarget(
  storedMode: unknown,
  targetSessionId: string | null,
): CronSessionTarget {
  // A concrete id wins so databases touched by older runtimes remain readable.
  if (targetSessionId !== null) {
    return { mode: 'sessionId', sessionId: text(targetSessionId, 'targetSessionId') };
  }
  if (storedMode === 'new') return { mode: 'new' };
  if (storedMode === 'sessionId') return { mode: 'sessionId' };
  throw new Error('Stored sessionTargetMode is invalid');
}

function optionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value.trim() === '') return null;
  return value.trim();
}

export function text(value: string, field: string): string {
  if (value.trim().length === 0) invalid(`${field} must be non-empty`);
  return value;
}

export function timestamp(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0)
    invalid(`${field} must be a Unix millisecond integer`);
}

export function invalid(message: string): never {
  throw new CronRepositoryError('CRON_INVALID', message);
}

export function changes(value: unknown): number {
  return typeof value === 'object' && value !== null && 'changes' in value
    ? Number((value as { changes: unknown }).changes)
    : 0;
}

function sqliteConstraint(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if (
    'code' in error &&
    typeof (error as { code: unknown }).code === 'string' &&
    (error as { code: string }).code.startsWith('SQLITE_CONSTRAINT')
  ) {
    return true;
  }
  const reason = 'reason' in error ? (error as { reason?: unknown }).reason : undefined;
  if (typeof reason !== 'object' || reason === null) return false;
  const tag = '_tag' in reason ? (reason as { _tag?: unknown })._tag : undefined;
  if (tag === 'ConstraintError' || tag === 'UniqueViolation') return true;
  const cause = 'cause' in reason ? (reason as { cause?: unknown }).cause : undefined;
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    typeof (cause as { code: unknown }).code === 'string' &&
    (cause as { code: string }).code.startsWith('SQLITE_CONSTRAINT')
  );
}

/** Existing targets include paused definitions; deleted definitions no longer classify a session. */
export function listCronTargetSessionIds(db: AppDb): string[] {
  return db
    .all<{ id: string }>(
      sql`
        SELECT target_session_id AS id
        FROM local_runtime_v2_cron_definitions
        WHERE deleted_at_ms IS NULL AND target_session_id IS NOT NULL
      `,
    )
    .map((row) => row.id);
}
