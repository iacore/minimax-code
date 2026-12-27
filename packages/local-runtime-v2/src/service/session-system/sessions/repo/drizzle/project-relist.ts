import type { AppDb } from '../../../../../infra/db/client.js';
import { sql } from '../../../../../infra/db/sql.js';
import {
  eligible,
  listedProjectPredicate,
  ordinarySidebarSession,
} from '../../../projects/sidebar/predicate.js';
import { listInternalDefaultRootIds } from '../../../shared/internal-default-roots.js';
import { listedFirstValues } from '../../../shared/project-list-position.js';

/** The newest Project row before a Session insert; rows the insert creates get higher ids. */
export function latestProjectId(db: AppDb): number {
  return (
    db.get<{ id: number | null }>(sql`SELECT MAX(project_id) AS id FROM local_runtime_projects`)?.id ??
    0
  );
}

/**
 * A workspace Project leaves the sidebar list when it no longer lists a task (all of them
 * deleted, say, or only ones the sidebar does not show are left) and comes back with a new one.
 * It is then listed first, like a Project the user adds. Whether it was listed is the sidebar's
 * own rule (`listedProjectPredicate`), except that Bunny-created tasks count as listed: their ids
 * are known to the sidebar query, not to this repository. Projects that still list a task,
 * set-up and pinned Projects (they never left the sidebar) and the rows this insert created keep
 * their position.
 */
export function relistReturningProject(
  db: AppDb,
  {
    sessionId,
    lastProjectId,
    nowMs,
    agentInternalWorkspaceDir,
  }: {
    sessionId: string;
    lastProjectId: number;
    nowMs: number;
    agentInternalWorkspaceDir?: (agentName: string) => string;
  },
): void {
  const project = db.get<{ projectId: number }>(
    sql`SELECT local_runtime_projects.project_id AS projectId
      FROM local_runtime_sessions
      INNER JOIN local_runtime_projects
        ON local_runtime_projects.project_id = local_runtime_sessions.project_id
      WHERE local_runtime_sessions.session_id = ${sessionId}
        AND local_runtime_projects.project_kind = 'workspace'
        AND local_runtime_projects.pinned = 0
        AND local_runtime_projects.project_id <= ${lastProjectId}
        AND ${eligible()}
        AND ${ordinarySidebarSession}`,
  );
  if (!project) return;
  const internalRootIds = listInternalDefaultRootIds(db, agentInternalWorkspaceDir);
  // An internal root is not listed and does not bring its Project back.
  if (internalRootIds.includes(sessionId)) return;
  const listedBefore = db.get<{ projectId: number }>(
    sql`SELECT local_runtime_projects.project_id AS projectId
      FROM local_runtime_projects
      WHERE local_runtime_projects.project_id = ${project.projectId}
        AND ${listedProjectPredicate(db, {
          internalRootIds,
          projectId: project.projectId,
          excludedSessionId: sessionId,
        })}`,
  );
  if (listedBefore) return;
  const values = listedFirstValues(db, nowMs);
  db.run(
    sql`UPDATE local_runtime_projects SET listed_at_ms = ${values.listedAtMs}
      WHERE project_id = ${project.projectId}`,
  );
}
