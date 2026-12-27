import { projectConversationRootPredicate } from '../../sessions/repo/filters.js';
import type { AppDb } from '../../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { explicitWorkspaceProjectPredicate } from '../repo/activity.js';
import type { NormalizedSidebarQuery } from './context.js';
import { sessionAfterProjectRemoval } from '../../shared/project-removal.js';

export const TRUSTED_IM_MARKER = '[mavis:trusted-legacy-im-root]';
const SESSION_ID = sql.literal('local_runtime_sessions.session_id');
const PROJECT_ID = sql.literal('local_runtime_projects.project_id');

export const ordinarySidebarSession: SqlFragment = sql`(local_runtime_sessions.purpose IS NULL OR local_runtime_sessions.purpose <> 'miniapp-authoring')`;
const trustedImRoot: SqlFragment = sql`(local_runtime_sessions.session_type = 'root'
  AND local_runtime_sessions.session_kind = 'conversation'
  AND (local_runtime_sessions.purpose = ${TRUSTED_IM_MARKER}
    OR substr(local_runtime_sessions.purpose, -${TRUSTED_IM_MARKER.length + 1}) = ${`\n${TRUSTED_IM_MARKER}`}))`;
export const canonicalOwner: SqlFragment = sql`CASE WHEN local_runtime_sessions.agent_name IN ('main','mavis') THEN 'mavis' ELSE local_runtime_sessions.agent_name END`;
export const isDone: SqlFragment = sql`(local_runtime_sessions.status = 'idle' AND EXISTS (
  SELECT 1 FROM local_runtime_session_agent_state
  WHERE local_runtime_session_agent_state.session_id = local_runtime_sessions.session_id
    AND local_runtime_session_agent_state.terminal_outcome = 'completed'
) AND NOT EXISTS (
  SELECT 1 FROM local_runtime_turn_ingress
  WHERE local_runtime_turn_ingress.session_id = local_runtime_sessions.session_id
    AND local_runtime_turn_ingress.status = 'accepted'
))`;
function membership(
  column: SqlFragment,
  values: readonly (string | number)[],
  negate = false,
): SqlFragment {
  const list = JSON.stringify(values);
  return negate
    ? sql`${column} NOT IN (SELECT value FROM json_each(${list}))`
    : sql`${column} IN (SELECT value FROM json_each(${list}))`;
}
export function eligible(
  includeHiddenProject = false,
  internalRootIds: readonly string[] = [],
  includeArchived = false,
  bunny?: Pick<NormalizedSidebarQuery, 'bunnyCreatedIds' | 'showBunnyCreatedSessions'>,
): SqlFragment {
  const conditions: (SqlFragment | undefined)[] = [
    sql`local_runtime_sessions.columnar_version = 3`,
    includeArchived ? undefined : sql`local_runtime_sessions.archived = 0`,
    sql`local_runtime_sessions.parent_session_id IS NULL`,
    includeHiddenProject ? undefined : sql`local_runtime_projects.hidden = 0`,
    sessionAfterProjectRemoval(),
    membership(SESSION_ID, internalRootIds, true),
    bunny && !bunny.showBunnyCreatedSessions && bunny.bunnyCreatedIds.length
      ? membership(SESSION_ID, bunny.bunnyCreatedIds, true)
      : undefined,
  ];
  const branches: SqlFragment[] = [];
  if (bunny?.showBunnyCreatedSessions && bunny.bunnyCreatedIds.length) {
    branches.push(
      sql`(local_runtime_sessions.session_kind = 'conversation' AND ${membership(SESSION_ID, bunny.bunnyCreatedIds)})`,
    );
  }
  branches.push(
    sql`(local_runtime_sessions.session_type = 'branch'
      AND local_runtime_sessions.visibility <> 'hidden'
      AND local_runtime_sessions.session_kind NOT IN ('peek', 'task', 'channel'))`,
    sql`(local_runtime_sessions.session_type = 'branch' AND local_runtime_sessions.session_kind = 'channel')`,
    sql`(local_runtime_sessions.visibility <> 'hidden' AND ${projectConversationRootPredicate()})`,
  );
  conditions.push(sql.or(branches));
  return sql.and(conditions.filter((condition): condition is SqlFragment => condition !== undefined));
}
/**
 * Whether a Project is in the sidebar list. A workspace project stays listed after all of its
 * conversations are archived; only an explicit removal (hidden) takes it out of the sidebar. The
 * default "no project" bucket still needs an active conversation, and a project the user created
 * is listed before its first conversation. Existence includes pinned sessions but never internal
 * ones. The sidebar query and the Session repository (which lists a returning project first)
 * share it; `excludedSessionId` asks how it stood before that Session was created.
 */
export function listedProjectPredicate(
  _db: AppDb,
  {
    internalRootIds,
    query,
    excludedSessionId,
    projectId,
  }: {
    internalRootIds: readonly string[];
    /** The sidebar query's own visibility inputs; absent where they are not known. */
    query?: Parameters<typeof eligible>[3];
    excludedSessionId?: string;
    projectId?: number;
  },
): SqlFragment {
  // Resolve projects with matching sessions once; scope single-project relist checks by project ID.
  const hasEligibleSession = (includeArchived: boolean): SqlFragment => {
    const conditions: (SqlFragment | undefined)[] = [
      projectId === undefined ? undefined : sql`local_runtime_sessions.project_id = ${projectId}`,
      excludedSessionId === undefined
        ? undefined
        : sql`local_runtime_sessions.session_id <> ${excludedSessionId}`,
      eligible(false, internalRootIds, includeArchived, query),
      ordinarySidebarSession,
    ];
    const where = sql.and(conditions.filter((condition): condition is SqlFragment => condition !== undefined));
    const limit = projectId === undefined ? sql.literal('') : sql`LIMIT 1`;
    return sql`local_runtime_projects.project_id IN (
      SELECT local_runtime_sessions.project_id
      FROM local_runtime_sessions
      INNER JOIN local_runtime_projects
        ON local_runtime_projects.project_id = local_runtime_sessions.project_id
      WHERE ${where}
      ${limit}
    )`;
  };
  return sql.or([
    hasEligibleSession(false),
    sql`(local_runtime_projects.project_kind = 'workspace' AND ${hasEligibleSession(true)})`,
    explicitWorkspaceProjectPredicate,
  ]);
}
export function sidebarProjectPredicate(
  q: NormalizedSidebarQuery,
  includePinnedProject = false,
): SqlFragment {
  const conditions: (SqlFragment | undefined)[] = [
    sql`local_runtime_projects.hidden = 0`,
    includePinnedProject ? undefined : sql`local_runtime_projects.pinned = 0`,
    membership(PROJECT_ID, q.excludedProjectIds, true),
  ];
  return sql.and(conditions.filter((condition): condition is SqlFragment => condition !== undefined));
}
export function sidebarPredicate(q: NormalizedSidebarQuery, includePinnedProject = false): SqlFragment {
  const typeConditions: Record<string, SqlFragment> = {
    chat: sql`local_runtime_projects.project_kind = 'default'`,
    task: sql`local_runtime_projects.project_kind = 'workspace'`,
    cron: sql.or([
      sql`local_runtime_sessions.session_kind = 'cron'`,
      membership(SESSION_ID, q.cronTargetIds),
    ]),
    im: sql.or([
      sql`local_runtime_sessions.session_kind = 'channel'`,
      membership(SESSION_ID, q.bindingIds),
      trustedImRoot,
    ]),
  };
  const statusConditions: Record<string, SqlFragment> = {
    working: sql`local_runtime_sessions.status = 'started'`,
    done: isDone,
    unread: membership(SESSION_ID, q.unreadIds),
  };
  const conditions: (SqlFragment | undefined)[] = [
    eligible(false, q.internalRootIds, false, q),
    ordinarySidebarSession,
    sidebarProjectPredicate(q, includePinnedProject),
    membership(SESSION_ID, q.excludedIds, true),
    anyOf(q.types.map((value) => typeConditions[value])),
    anyOf(q.statuses.map((value) => statusConditions[value])),
    q.agentNames.length ? membership(canonicalOwner, q.agentNames) : undefined,
    q.activityDays
      ? sql`local_runtime_sessions.updated_at_ms >= ${q.nowMs - q.activityDays * 86400000}`
      : undefined,
  ];
  return sql.and(conditions.filter((condition): condition is SqlFragment => condition !== undefined));
}
function anyOf(conditions: readonly (SqlFragment | undefined)[]): SqlFragment | undefined {
  const active = conditions.filter((condition): condition is SqlFragment => condition !== undefined);
  return active.length > 0 ? sql.or(active) : undefined;
}
export function tupleAfter(
  columns: SqlFragment[],
  values: unknown[] | undefined,
  descending: boolean[],
): SqlFragment | undefined {
  if (!values) return undefined;
  const branches = columns.map((column, i) => {
    const equals = columns.slice(0, i).map((c, j) => sql`${c} = ${values[j]}`);
    const comparison = descending[i]
      ? sql`${column} < ${values[i]}`
      : sql`${column} > ${values[i]}`;
    return sql.and([...equals, comparison]);
  });
  return sql.or(branches);
}
