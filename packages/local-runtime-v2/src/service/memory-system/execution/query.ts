import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import type {
  MemoryExecutionCall,
  MemoryExecutionListInput,
  MemoryExecutionQuery,
  MemoryExecutionUsage,
} from './contracts.js';

interface MemoryExecutionTask {
  readonly taskId: string;
  readonly stage: string;
  readonly operation: string;
  readonly sourceRef: string | null;
  readonly sourceRevision: string | null;
  readonly previewId: string | null;
  readonly startedAtMs: number;
  readonly finishedAtMs: number | null;
  readonly status: string;
  readonly reason: string | null;
}

const taskColumns = sql`task_id AS taskId, stage AS stage, operation AS operation,
  source_ref AS sourceRef, source_revision AS sourceRevision, preview_id AS previewId,
  started_at_ms AS startedAtMs, finished_at_ms AS finishedAtMs, status AS status,
  reason AS reason`;

const callColumns = sql`call_id AS callId, task_id AS taskId, ordinal AS ordinal,
  source_ref AS sourceRef, model AS model, reasoning_effort AS reasoningEffort,
  started_at_ms AS startedAtMs, finished_at_ms AS finishedAtMs, stop_reason AS stopReason,
  input_tokens AS inputTokens, output_tokens AS outputTokens,
  cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens,
  total_tokens AS totalTokens`;

const tokenKeys = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'totalTokens',
] as const;
function missingUsage(call: MemoryExecutionCall): boolean {
  return tokenKeys.some((key) => call[key] === null);
}
function aggregate(rows: readonly MemoryExecutionCall[]): MemoryExecutionUsage {
  const sum = (key: (typeof tokenKeys)[number]) => {
    const known = rows.flatMap((row) => (row[key] === null ? [] : [row[key]]));
    return rows.length > 0 && known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
  };
  const missingUsageCount = rows.filter(missingUsage).length;
  return {
    requestCount: rows.length,
    finishedCount: rows.filter((row) => row.finishedAtMs !== null).length,
    missingUsageCount,
    incomplete: missingUsageCount > 0,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'),
    totalTokens: sum('totalTokens'),
  };
}
export function createMemoryExecutionQuery(db: AppDb): MemoryExecutionQuery {
  const readCalls = (taskIds: string[]): MemoryExecutionCall[] =>
    taskIds.length === 0
      ? []
      : db.all<MemoryExecutionCall>(
          sql`SELECT ${callColumns} FROM local_runtime_v2_memory_execution_calls
            WHERE ${sql.in('task_id', taskIds)}
            ORDER BY ordinal ASC`,
        );
  return {
    listTasks(input: MemoryExecutionListInput = {}) {
      const limit = validateQuery(input);
      const predicates = queryPredicates(input);
      const where = predicates.length > 0 ? sql`WHERE ${sql.and(predicates)}` : sql.literal('');
      const rows = db.all<MemoryExecutionTask>(
        sql`SELECT ${taskColumns} FROM local_runtime_v2_memory_execution_tasks
          ${where}
          ORDER BY started_at_ms DESC, task_id DESC
          LIMIT ${limit + 1}`,
      );
      const page = rows.slice(0, limit);
      const records = page.length ? readCalls(page.map((row) => row.taskId)) : [];
      const last = page.at(-1);
      return {
        tasks: page.map((row) => ({
          ...row,
          missingCompletion: row.finishedAtMs === null,
          usage: aggregate(records.filter((call) => call.taskId === row.taskId)),
        })),
        ...(rows.length > limit && last
          ? { nextCursor: { startedAtMs: last.startedAtMs, taskId: last.taskId } }
          : {}),
      };
    },
    getTask(taskId) {
      const row = db.get<MemoryExecutionTask>(
        sql`SELECT ${taskColumns} FROM local_runtime_v2_memory_execution_tasks
          WHERE task_id = ${taskId}`,
      );
      if (!row) return null;
      const records = readCalls([taskId]);
      return {
        ...row,
        missingCompletion: row.finishedAtMs === null,
        usage: aggregate(records),
        calls: records.map((call) => ({ ...call, missingUsage: missingUsage(call) })),
      };
    },
  };
}

function validateQuery(input: MemoryExecutionListInput): number {
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new Error('invalid-execution-query-limit');
  if (input.stage && !['migration', 'capture', 'consolidation'].includes(input.stage))
    throw new Error('invalid-execution-query-stage');
  validateTime(input.startedAfterMs);
  validateTime(input.before?.startedAtMs);
  if (input.before && !input.before.taskId) throw new Error('invalid-execution-query-cursor');
  return limit;
}

function queryPredicates(input: MemoryExecutionListInput): SqlFragment[] {
  const predicates: SqlFragment[] = [];
  if (input.stage) predicates.push(sql`stage = ${input.stage}`);
  if (input.sourceRef) predicates.push(sql`source_ref = ${input.sourceRef}`);
  if (input.startedAfterMs !== undefined) {
    predicates.push(sql`started_at_ms > ${input.startedAfterMs}`);
  }
  if (input.before) {
    predicates.push(
      sql`(started_at_ms < ${input.before.startedAtMs}
        OR (started_at_ms = ${input.before.startedAtMs} AND task_id < ${input.before.taskId}))`,
    );
  }
  return predicates;
}

function validateTime(value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
    throw new Error('invalid-execution-query-time');
}
