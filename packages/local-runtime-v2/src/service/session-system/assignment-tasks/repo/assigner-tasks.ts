import type { BunnyDb, BunnyTx } from '../../../../infra/db/bunny-store.js';
import { sql } from '../../../../infra/db/sql.js';

/**
 * The task graph's part of resetting one assigner's work: the tasks that assigner recorded
 * and their events. Tasks other assigners recorded are never counted, deleted or cleared.
 * Deletes join the caller's Bunny-store transaction; events go with their task rows by
 * cascade. The caller reloads the repository's assigner index after the transaction commits.
 */
export interface AssignerTasks {
  /** Sessions with a task this assigner recorded, optionally limited to `among`. */
  sessionIds(among?: readonly string[]): string[];
  /** Events of this assigner's tasks. */
  eventCount(db?: BunnyDb | BunnyTx): number;
  /** Deletes every task this assigner recorded; returns how many went. */
  clear(tx: BunnyTx): number;
  /** Deletes this assigner's tasks of these Sessions; returns how many tasks and events went. */
  clearSessions(tx: BunnyTx, sessionIds: readonly string[]): { tasks: number; events: number };
}

export function createAssignerTasks(bunny: BunnyDb, assignerAgentName: string): AssignerTasks {
  const assigned = sql`assigner_agent_name = ${assignerAgentName}`;
  return {
    sessionIds: (among) =>
      bunny
        .all<{ sessionId: string }>(
          sql`SELECT session_id AS sessionId FROM local_runtime_assignment_tasks
            WHERE ${assigned}
              ${among ? sql`AND ${sql.in('session_id', [...among])}` : sql.literal('')}`,
        )
        .map((row) => row.sessionId),
    eventCount: (db = bunny) => {
      const row = db.get<{ value: number }>(
        sql`SELECT count(*) AS value FROM local_runtime_assignment_task_events
          WHERE task_id IN (
            SELECT task_id FROM local_runtime_assignment_tasks WHERE ${assigned}
          )`,
      );
      return row?.value ?? 0;
    },
    clear: (tx) => tx.run(sql`DELETE FROM local_runtime_assignment_tasks WHERE ${assigned}`).changes,
    clearSessions: (tx, sessionIds) => {
      const taskIds = sessionIds.length
        ? tx
            .all<{ taskId: string }>(
              sql`SELECT task_id AS taskId FROM local_runtime_assignment_tasks
                WHERE ${assigned} AND ${sql.in('session_id', [...sessionIds])}`,
            )
            .map((row) => row.taskId)
        : [];
      if (!taskIds.length) return { tasks: 0, events: 0 };
      const events =
        tx.get<{ value: number }>(
          sql`SELECT count(*) AS value FROM local_runtime_assignment_task_events
            WHERE ${sql.in('task_id', taskIds)}`,
        )?.value ?? 0;
      const tasks = tx.run(
        sql`DELETE FROM local_runtime_assignment_tasks WHERE ${sql.in('task_id', taskIds)}`,
      ).changes;
      return { tasks, events };
    },
  };
}
