import { sql, type SqlFragment } from '../../../../infra/db/sql.js';

// The published v5 triggers own aggregates excluding Channel Sessions. Add Channel
// activity at read time so older builds can keep writing the same shared database.
// Keep the partial-index predicate explicit so SQLite can use the v6 project indexes.
export const channelProjectPredicate: SqlFragment = sql`local_runtime_sessions.project_id = local_runtime_projects.project_id
  AND local_runtime_sessions.columnar_version = 3 AND local_runtime_sessions.archived = 0
  AND local_runtime_sessions.visibility <> 'hidden' AND local_runtime_sessions.session_kind NOT IN ('peek', 'cron')
  AND local_runtime_sessions.session_kind = 'channel'`;
export const projectActivityExpression: SqlFragment = sql`MAX(local_runtime_projects.latest_activity_at_ms, COALESCE(
  (SELECT MAX(local_runtime_sessions.updated_at_ms) FROM local_runtime_sessions WHERE ${channelProjectPredicate}), 0))`;

/**
 * Activity time of a project in lists: the time clients show and the catalog
 * (`ListProjects`) order. A project the user created explicitly may have no
 * conversation yet; it uses its creation time until it has activity. The sidebar
 * list orders by position instead (`projectListPositionExpression`).
 */
export const projectListActivityExpression: SqlFragment = sql`MAX(${projectActivityExpression}, local_runtime_projects.created_at_ms)`;

/**
 * A visible workspace Project with stored folders stays listed without
 * conversations. Rows created implicitly by a conversation still need one.
 */
export const explicitWorkspaceProjectPredicate: SqlFragment = sql`(local_runtime_projects.project_kind = 'workspace'
  AND local_runtime_projects.hidden = 0
  AND CASE WHEN json_valid(local_runtime_projects.extra_data_json)
    THEN json_type(local_runtime_projects.extra_data_json, '$.workspaceRoots') IS NOT NULL
    ELSE 0 END)`;
