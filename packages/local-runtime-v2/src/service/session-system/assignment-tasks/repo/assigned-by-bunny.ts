import { BUNNY_AGENT_NAME } from '@mavis/shared/agent-avatar';

import type { BunnyDb } from '../../../../infra/db/bunny-store.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import type { SessionAssignment } from './contract.js';

const ID_CHUNK = 500;

/**
 * The one definition of "Bunny assigned this task": the task graph records
 * Bunny as its assigner. Ownership of whole Session trees (Bunny's own
 * Sessions, its Cron runs and their descendants) is a different question.
 */
export function isAssignedByBunny<T extends Pick<SessionAssignment, 'assignerAgentName'>>(
  assignment: T | null | undefined,
): assignment is T {
  return assignment?.assignerAgentName === BUNNY_AGENT_NAME;
}

/**
 * Sessions whose task Bunny assigned, read from the Bunny store. Not filtered by
 * Session existence: shared-database queries match them against live rows.
 */
export function readBunnyAssignedSessionIds(db: BunnyDb): string[] {
  return db
    .all<{ sessionId: string }>(
      sql`SELECT session_id AS sessionId FROM local_runtime_assignment_tasks
        WHERE assigner_agent_name = ${BUNNY_AGENT_NAME}`,
    )
    .map((row) => row.sessionId);
}

/** Assigner agent per Session that has a task; every task when `sessionIds` is omitted. */
export function readAssignerBySession(
  db: BunnyDb,
  sessionIds?: readonly string[],
): ReadonlyMap<string, string> {
  const select = (ids?: string[]) =>
    db.all<{ sessionId: string; assigner: string }>(
      sql`SELECT session_id AS sessionId, assigner_agent_name AS assigner
        FROM local_runtime_assignment_tasks
        ${ids ? sql`WHERE ${sql.in('session_id', ids)}` : sql.literal('')}`,
    );
  const unique = sessionIds ? [...new Set(sessionIds)] : undefined;
  const rows = unique
    ? Array.from({ length: Math.ceil(unique.length / ID_CHUNK) }, (_, index) =>
        select(unique.slice(index * ID_CHUNK, (index + 1) * ID_CHUNK)),
      ).flat()
    : select();
  return new Map(rows.map((row) => [row.sessionId, row.assigner]));
}

/**
 * {@link isAssignedByBunny} for shared-database queries over `sessions`. Tasks
 * live in the Bunny store, a different SQLite file, so the caller reads the
 * assigned ids there ({@link readBunnyAssignedSessionIds}) and hands them over
 * as one JSON array parameter.
 */
export function assignedByBunnyCondition(bunnyAssignedSessionIds: readonly string[]): SqlFragment {
  return sql`local_runtime_sessions.session_id in (select value from json_each(${JSON.stringify(bunnyAssignedSessionIds)}))`;
}
