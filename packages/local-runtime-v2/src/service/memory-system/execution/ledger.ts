import { AsyncLocalStorage } from 'node:async_hooks';

import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';
import type { MemoryModelCallObserver } from '../model-call/observed-call.js';
import type { MemoryExecutionTaskInput } from './contracts.js';
import { createMemoryExecutionQuery } from './query.js';
import { sequentialUuid } from '@mavis/shared/sequential-id';

interface TaskContext {
  readonly taskId: string;
  ordinal: number;
  writeFailed: boolean;
}
interface ExecutionContext {
  readonly task: TaskContext;
  readonly sourceRef: string;
}
/** 元数据写失败必须显式传出，领域层的模型错误分类不能掩盖账本故障。 */
class MemoryExecutionWriteError extends Error {
  constructor() {
    super('memory-execution-write-failed');
  }
}
export class MemoryExecutionLedger {
  private readonly context = new AsyncLocalStorage<ExecutionContext>();
  readonly query;
  constructor(
    private readonly db: AppDb,
    private readonly nowMs: () => number = Date.now,
  ) {
    this.query = createMemoryExecutionQuery(db);
  }
  private write<T>(action: () => T): T {
    const task = this.context.getStore()?.task;
    if (task?.writeFailed) throw new MemoryExecutionWriteError();
    try {
      return action();
    } catch {
      if (task) task.writeFailed = true;
      throw new MemoryExecutionWriteError();
    }
  }
  async run<T extends { readonly status: string; readonly reason?: string }>(
    input: MemoryExecutionTaskInput,
    action: () => Promise<T>,
  ): Promise<T> {
    const taskId = sequentialUuid();
    this.write(() =>
      this.db.run(
        sql`INSERT INTO local_runtime_v2_memory_execution_tasks
          (task_id, stage, operation, source_ref, source_revision, started_at_ms, status)
          VALUES (${taskId}, ${input.stage}, ${input.operation}, ${input.sourceRef},
            ${input.sourceRevision ?? null}, ${this.nowMs()}, 'started')`,
      ),
    );
    const task: TaskContext = { taskId, ordinal: 0, writeFailed: false };
    return this.context.run({ task, sourceRef: input.sourceRef }, async () => {
      let result: T;
      try {
        result = await action();
      } catch (error) {
        this.write(() =>
          this.db.run(
            sql`UPDATE local_runtime_v2_memory_execution_tasks
              SET status = 'failed', reason = 'execution-threw', finished_at_ms = ${this.nowMs()}
              WHERE task_id = ${taskId}`,
          ),
        );
        throw error;
      }
      this.write(() =>
        this.db.run(
          sql`UPDATE local_runtime_v2_memory_execution_tasks
            SET status = ${result.status}, reason = ${result.reason ?? null},
              finished_at_ms = ${this.nowMs()}
            WHERE task_id = ${taskId}`,
        ),
      );
      return result;
    });
  }
  withSource<T>(sourceRef: string, action: () => Promise<T>): Promise<T> {
    const context = this.context.getStore();
    if (!context) throw new Error('memory-execution-context-missing');
    return this.context.run({ ...context, sourceRef }, action);
  }
  readonly modelCalls: MemoryModelCallObserver = {
    started: (input) => {
      const context = this.context.getStore();
      if (!context) throw new Error('memory-execution-context-missing');
      const callId = sequentialUuid();
      this.write(() =>
        this.db.run(
          sql`INSERT INTO local_runtime_v2_memory_execution_calls
            (call_id, task_id, ordinal, source_ref, model, reasoning_effort, started_at_ms)
            VALUES (${callId}, ${context.task.taskId}, ${++context.task.ordinal},
              ${context.sourceRef}, ${input.model}, ${input.reasoningEffort},
              ${input.startedAtMs})`,
        ),
      );
      return callId;
    },
    finished: (callId, result) => {
      this.write(() =>
        this.db.run(
          sql`UPDATE local_runtime_v2_memory_execution_calls SET
            finished_at_ms = ${result.finishedAtMs},
            stop_reason = ${result.stopReason},
            input_tokens = ${result.usage?.input ?? null},
            output_tokens = ${result.usage?.output ?? null},
            cache_read_tokens = ${result.usage?.cacheRead ?? null},
            cache_write_tokens = ${result.usage?.cacheWrite ?? null},
            total_tokens = ${result.usage?.totalTokens ?? null}
            WHERE call_id = ${callId}`,
        ),
      );
    },
  };
}
