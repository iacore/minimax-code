import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import { listedFirstValues } from './project-list-position.js';

// The boundary IDs distinguish old and new sessions created in the same millisecond.
export function recordProjectRemoval(
  db: AppDb,
  project: { readonly projectId: number },
  atMs: number,
  newlyCreatedSessionId?: string,
): void {
  const boundaryIds = db
    .all<{ id: string }>(
      sql`SELECT session_id AS id FROM local_runtime_sessions
        WHERE project_id = ${project.projectId} AND created_at_ms = ${atMs}
          ${newlyCreatedSessionId ? sql`AND session_id <> ${newlyCreatedSessionId}` : sql.literal('')}`,
    )
    .map((row) => row.id);
  db.run(
    sql`UPDATE local_runtime_projects
      SET extra_data_json = json_set(extra_data_json, '$.sidebarRemoval',
        json(${JSON.stringify({ atMs, boundaryIds })}))
      WHERE project_id = ${project.projectId}`,
  );
}

/**
 * Brings one task that predates the latest removal back into the sidebar, for
 * example when the user unpins it. Other old tasks stay removed, and the
 * project becomes visible again only when that task is itself listable.
 * A later removal rewrites `sidebarRemoval` and drops these exceptions.
 * Returns whether the task was hidden by a removal.
 */
export function restoreSessionAfterProjectRemoval(
  db: AppDb,
  sessionId: string,
  nowMs: number,
  isListable: () => boolean,
): boolean {
  const row = db.get<{
    readonly projectId: number;
    readonly hidden: number;
    readonly updatedAtMs: number;
    readonly extraDataJson: string;
    readonly afterRemoval: number;
  }>(
    sql`SELECT local_runtime_projects.project_id AS projectId,
        local_runtime_projects.hidden AS hidden,
        local_runtime_projects.updated_at_ms AS updatedAtMs,
        local_runtime_projects.extra_data_json AS extraDataJson,
        ${sessionAfterProjectRemoval()} AS afterRemoval
      FROM local_runtime_sessions
      INNER JOIN local_runtime_projects
        ON local_runtime_projects.project_id = local_runtime_sessions.project_id
      WHERE local_runtime_sessions.session_id = ${sessionId}`,
  );
  if (!row || (row.hidden === 0 && row.afterRemoval)) return false;
  // Older removals predate the boundary field; keep the rest of that project removed.
  if (!readSidebarRemoval(row.extraDataJson)) recordProjectRemoval(db, row, row.updatedAtMs);
  db.run(
    sql`UPDATE local_runtime_projects
      SET extra_data_json = json_set(extra_data_json, '$.sidebarRemoval.restoredIds',
        json(${JSON.stringify(restoredIdsWith(db, row.projectId, sessionId))}))
      WHERE project_id = ${row.projectId}`,
  );
  if (row.hidden !== 0 && isListable()) {
    // The removed project comes back with this task and is listed first.
    const { listedAtMs, hidden } = listedFirstValues(db, nowMs, { unhide: true });
    db.run(
      sql`UPDATE local_runtime_projects
        SET listed_at_ms = ${listedAtMs}, hidden = ${hidden ?? 0}, updated_at_ms = ${nowMs}
        WHERE project_id = ${row.projectId}`,
    );
  }
  return true;
}

function readSidebarRemoval(extraDataJson: string): { restoredIds?: unknown } | undefined {
  try {
    const removal = (JSON.parse(extraDataJson) as { sidebarRemoval?: unknown }).sidebarRemoval;
    return removal && typeof removal === 'object' ? removal : undefined;
  } catch {
    return undefined;
  }
}

function restoredIdsWith(db: AppDb, projectId: number, sessionId: string): string[] {
  const extra = db.get<{ extraDataJson: string }>(
    sql`SELECT extra_data_json AS extraDataJson FROM local_runtime_projects
      WHERE project_id = ${projectId}`,
  )?.extraDataJson;
  const current = readSidebarRemoval(extra ?? '{}')?.restoredIds;
  const ids = Array.isArray(current)
    ? current.filter((id): id is string => typeof id === 'string')
    : [];
  return ids.includes(sessionId) ? ids : [...ids, sessionId];
}

export function sessionAfterProjectRemoval(): SqlFragment {
  return sql`(json_extract(local_runtime_projects.extra_data_json, '$.sidebarRemoval.atMs') IS NULL
    OR local_runtime_sessions.created_at_ms > json_extract(local_runtime_projects.extra_data_json, '$.sidebarRemoval.atMs')
    OR (local_runtime_sessions.created_at_ms = json_extract(local_runtime_projects.extra_data_json, '$.sidebarRemoval.atMs')
      AND local_runtime_sessions.session_id NOT IN (
        SELECT value FROM json_each(local_runtime_projects.extra_data_json, '$.sidebarRemoval.boundaryIds')
      ))
    OR local_runtime_sessions.session_id IN (
      SELECT value FROM json_each(local_runtime_projects.extra_data_json, '$.sidebarRemoval.restoredIds')
    ))`;
}

export function sessionNotRemovedFromProject(): SqlFragment {
  return sql`NOT EXISTS (SELECT 1 FROM local_runtime_projects
    WHERE local_runtime_projects.project_id = local_runtime_sessions.project_id AND NOT ${sessionAfterProjectRemoval()})`;
}

/**
 * Session 在侧栏能看到：所在项目没有隐藏（侧栏「移除项目」），Session 也不早于最近一次移除。
 * 和侧栏 `eligible` 的项目条件一致；移除后在同一项目新建任务会取消隐藏，但更早的任务仍然不算，
 * 只有取消置顶时恢复的任务（`sidebarRemoval.restoredIds`）例外。
 */
export function sessionInVisibleProject(): SqlFragment {
  return sql`NOT EXISTS (SELECT 1 FROM local_runtime_projects
    WHERE local_runtime_projects.project_id = local_runtime_sessions.project_id
      AND (local_runtime_projects.hidden <> 0 OR NOT ${sessionAfterProjectRemoval()}))`;
}
