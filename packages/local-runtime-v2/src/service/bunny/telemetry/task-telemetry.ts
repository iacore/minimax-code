import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';
import { isBunnyAgentName } from '@mavis/shared/agent-avatar';
import type { BunnyDb, BunnyTx } from '../../../infra/db/bunny-store.js';
import type { AssignmentTaskHistoryWrite } from '../../session-system/index.js';
import {
  incrementMetric,
  type MetricsClient,
} from '@mavis/shared/local-runtime-logging/metrics';
import { bunnyTaskHistoryMetrics } from './assignment-metrics.js';

interface TelemetryRow {
  readonly eventId: string;
  readonly event: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly occurredAtMs: number;
  readonly params: Record<string, string>;
}

const CLOSE_STATES = new Set(['completed', 'cancelled', 'taken_over']);
const REASONS = new Set(['review_passed', 'user_marked', 'cancelled', 'error']);
const TELEMETRY_INSERT_CHUNK = 100;

/** Original persisted history identity and time; never renderer state or replay time. */
function taskTelemetryRow(fact: AssignmentTaskHistoryWrite): TelemetryRow | undefined {
  if (!isBunnyAgentName(fact.assignerAgentName)) return;
  if (fact.type !== 'task.opened' && fact.type !== 'task.closed') return;
  const params: Record<string, string> = {
    task_session_id: fact.sessionId,
    assigner_session_id: fact.assignerSessionId,
    assigner_agent_name: fact.assignerAgentName,
  };
  if (fact.type === 'task.closed') {
    const close = closedTaskParams(fact.payload);
    if (!close) return;
    Object.assign(params, close);
  }
  return {
    eventId: `${fact.taskId}:${fact.type}:${fact.seq}:${fact.createdAtMs}`,
    event: fact.type === 'task.opened' ? 'bunny_task_create' : 'bunny_task_close',
    sessionId: fact.sessionId,
    seq: fact.seq,
    occurredAtMs: fact.createdAtMs,
    params,
  };
}

function closedTaskParams(
  p: Readonly<Record<string, unknown>>,
): Record<string, string> | undefined {
  const params: Record<string, string> = {};

  if (!CLOSE_STATES.has(String(p.state))) return;
  params.state = String(p.state);
  params.by = p.by === 'assigner' ? 'bunny' : 'user';
  if (REASONS.has(String(p.reason))) params.reason = String(p.reason);
  for (const [field, key] of Object.entries({
    user_turns: 'userTurns',
    user_message_count: 'userMessages',
    duration_ms: 'durationMs',
  })) {
    if (typeof p[key] === 'number' && Number.isFinite(p[key]) && p[key] >= 0)
      params[field] = String(p[key]);
  }
  if (typeof p.userTookOver === 'boolean') params.user_took_over = String(p.userTookOver);
  return params;
}

/** Same transaction as the task history. Failed analytics must not fail the task mutation. */
export function bunnyTaskHistoryObserver(
  ownerKind: string | undefined,
  metrics?: Pick<MetricsClient, 'counter'>,
  sessionDb?: AppDb,
) {
  const count = bunnyTaskHistoryMetrics(metrics);
  return (tx: BunnyTx, events: readonly AssignmentTaskHistoryWrite[]): void => {
    count(tx, events);
    if (ownerKind !== 'electron') return;
    try {
      const rows = events.flatMap((event) => taskTelemetryRow(event) ?? []);
      if (!rows.length) return;
      for (const row of rows)
        row.params.agent_name =
          sessionDb?.get<{ name: string | null }>(
            sql`SELECT agent_name AS name FROM local_runtime_sessions WHERE session_id = ${row.sessionId}`,
          )?.name ?? 'default';
      for (let start = 0; start < rows.length; start += TELEMETRY_INSERT_CHUNK)
        tx.run(sql`
          INSERT INTO local_runtime_bunny_task_telemetry
            ${sql.insert(
              rows.slice(start, start + TELEMETRY_INSERT_CHUNK).map((row) => ({
                event_id: row.eventId,
                event: row.event,
                session_id: row.sessionId,
                seq: row.seq,
                occurred_at_ms: row.occurredAtMs,
                params_json: JSON.stringify(row.params),
              })) as any,
            )}
          ON CONFLICT DO NOTHING
        `);
      const dropped = tx.all<{ id: string }>(
        sql`
          SELECT event_id AS id
          FROM local_runtime_bunny_task_telemetry
          ORDER BY occurred_at_ms DESC, seq DESC
          LIMIT 200 OFFSET 10000
        `,
      );
      if (dropped.length) {
        tx.run(sql`
          DELETE FROM local_runtime_bunny_task_telemetry
          WHERE ${sql.in(
            'event_id',
            dropped.map((row) => row.id),
          )}
        `);
        incrementMetric(metrics, 'bunny_telemetry_dropped_total', dropped.length, {
          reason: 'outbox_full',
        });
      }
    } catch {
      try {
        incrementMetric(metrics, 'bunny_telemetry_dropped_total', 1, { reason: 'write_failed' });
      } catch {
        /* Fail open. */
      }
    }
  };
}

/** Exact acknowledgements cannot delete a newer event after reset or a concurrent drain. */
export class BunnyTaskTelemetry {
  constructor(private readonly store: { readonly db: BunnyDb; hasData(): boolean }) {}
  pending(limit = 100) {
    if (!this.store.hasData()) return [];
    return this.store.db
      .all<{
        eventId: string;
        event: string;
        sessionId: string;
        seq: number;
        occurredAtMs: number;
        params: string;
      }>(
        sql`
          SELECT event_id AS eventId, event AS event, session_id AS sessionId,
                 seq AS seq, occurred_at_ms AS occurredAtMs, params_json AS params
          FROM local_runtime_bunny_task_telemetry
          ORDER BY occurred_at_ms ASC, seq ASC
          LIMIT ${Math.min(200, limit)}
        `,
      )
      .map((row) => ({
        ...row,
        params: JSON.parse(row.params) as Record<string, string>,
      }));
  }
  acknowledge(eventIds: readonly string[]): void {
    if (!eventIds.length || !this.store.hasData()) return;
    this.store.db.run(sql`
      DELETE FROM local_runtime_bunny_task_telemetry
      WHERE ${sql.in('event_id', [...eventIds])}
    `);
  }
}

/** Headless hosts neither produce nor expose Desktop business analytics. */
export function createBunnyTaskTelemetry(
  ownerKind: string | undefined,
  store: ConstructorParameters<typeof BunnyTaskTelemetry>[0],
) {
  return ownerKind === 'electron' ? new BunnyTaskTelemetry(store) : undefined;
}
