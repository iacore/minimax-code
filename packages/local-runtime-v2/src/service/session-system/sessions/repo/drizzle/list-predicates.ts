import { sql, type SqlFragment } from '../../../../../infra/db/sql.js';

import { normalizeAbsolutePath } from '../../../shared/path-normalization.js';
import { sessionAgentNamePredicate } from '../agent-name-predicate.js';
import type { SessionCountOptions, SessionListOptions } from '../contract.js';

export function sessionListPredicate(
  options: SessionListOptions | SessionCountOptions,
): SqlFragment | undefined {
  const clauses: Array<SqlFragment | undefined> = [
    sql`local_runtime_sessions.columnar_version = 3`,
    listAgentPredicate(options),
    listRuntimePredicate(options),
    workspacePredicate(options.workspaceDir),
    workspaceDirsPredicate(options.workspaceDirs),
    workspaceRootsPredicate(options.workspaceRoots),
    projectKeysPredicate(options.projectKeys),
    requiredWorkspacePredicate(options.requireWorkspaceDir),
    listOriginPredicate(options),
    listParentPredicate(options),
    archivedPredicate(options.archived),
    listTypePredicate(options),
    listVisibilityPredicate(options),
    includedKindsPredicate(options.includeSessionKinds),
    excludedKindsPredicate(options.excludeSessionKinds),
    startsWithPredicate(options.includePurposePrefix),
    notStartsWithPredicate(options.excludePurposePrefix),
    listSearchPredicate(options),
  ];
  const active = clauses.filter((clause): clause is SqlFragment => clause !== undefined);
  return active.length > 0 ? sql.and(active) : undefined;
}

function listAgentPredicate(options: SessionListOptions | SessionCountOptions): SqlFragment | undefined {
  return sessionAgentNamePredicate(options.agentName);
}

function listRuntimePredicate(options: SessionListOptions | SessionCountOptions): SqlFragment | undefined {
  return 'runtime' in options && options.runtime
    ? sql`local_runtime_sessions.runtime = ${options.runtime}`
    : undefined;
}

/** Windows 路径不区分大小写，按小写比较。 */
const WINDOWS_PATH = /^[A-Za-z]:[\\/]|^\\\\/u;

function workspacePredicate(workspaceDir: string | undefined): SqlFragment | undefined {
  if (workspaceDir === undefined) return undefined;
  const normalized = normalizeAbsolutePath(workspaceDir);
  if (!normalized) return sql`0`;
  return WINDOWS_PATH.test(normalized)
    ? sql`lower(local_runtime_sessions.workspace_dir) = ${normalized.toLocaleLowerCase()}`
    : sql`local_runtime_sessions.workspace_dir = ${normalized}`;
}

/** 落在其中任一工作目录；每个目录按 `workspaceDir` 同样的规则比较。空列表不限。 */
export function workspaceDirsPredicate(
  workspaceDirs: readonly string[] | undefined,
): SqlFragment | undefined {
  if (!workspaceDirs?.length) return undefined;
  const predicates = workspaceDirs.map((dir) => workspacePredicate(dir)!);
  return sql.or(predicates);
}

/** 工作目录是其中某个目录或在它之下；每个目录按 `workspaceDir` 同样的规则比较。空列表不限。 */
function workspaceRootsPredicate(roots: readonly string[] | undefined): SqlFragment | undefined {
  return roots?.length ? sql.or(roots.map(workspaceRootPredicate)) : undefined;
}

/** 比较前缀而不用 LIKE，路径里的 `%`、`_` 不会被当成通配符；长度由 SQLite 按字符计。 */
function workspaceRootPredicate(root: string): SqlFragment {
  const normalized = normalizeAbsolutePath(root);
  if (!normalized) return sql`0`;
  const windows = WINDOWS_PATH.test(normalized);
  const separator = windows ? '\\' : '/';
  const value = windows ? normalized.toLocaleLowerCase() : normalized;
  const prefix = value.endsWith(separator) ? value : `${value}${separator}`;
  const column = windows
    ? sql`lower(local_runtime_sessions.workspace_dir)`
    : sql`local_runtime_sessions.workspace_dir`;
  return sql`(${column} = ${value} OR substr(${column}, 1, length(${prefix})) = ${prefix})`;
}

/**
 * 属于其中任一项目的 Session。项目 key 和侧栏、项目接口一致：默认项目是 `default`，工作区项目是
 * `workspace:<项目目录>`（worktree 已归到主仓库）。Session 和项目的对应关系是 `project_id`。
 */
export function projectKeysPredicate(projectKeys: readonly string[] | undefined): SqlFragment | undefined {
  if (!projectKeys?.length) return undefined;
  // 一元加号让它不参与选索引：从项目索引反查会话的话，最近更新顺序得临时排序。
  return sql`+local_runtime_sessions.project_id IN (SELECT local_runtime_projects.project_id
    FROM local_runtime_projects
    WHERE ${projectKeySql()} IN (SELECT value FROM json_each(${JSON.stringify(projectKeys)})))`;
}

/** 项目行的 key：`default` 或 `workspace:<项目目录>`。 */
export function projectKeySql(): SqlFragment {
  return sql`CASE WHEN local_runtime_projects.project_kind = 'default' THEN 'default'
    ELSE 'workspace:' || local_runtime_projects.workspace_dir END`;
}

function requiredWorkspacePredicate(required: boolean | undefined): SqlFragment | undefined {
  return required ? sql`local_runtime_sessions.workspace_dir IS NOT NULL` : undefined;
}

function listParentPredicate(options: SessionListOptions | SessionCountOptions): SqlFragment | undefined {
  if (!('parentSessionId' in options) || options.parentSessionId === undefined) return undefined;
  return options.parentSessionId === null
    ? sql`local_runtime_sessions.parent_session_id IS NULL`
    : sql`local_runtime_sessions.parent_session_id = ${options.parentSessionId}`;
}

function listOriginPredicate(options: SessionListOptions | SessionCountOptions): SqlFragment | undefined {
  if (!('originCronId' in options) || options.originCronId === undefined) return undefined;
  if (options.originCronId === null) return sql`local_runtime_sessions.origin_cron_id IS NULL`;
  return options.originCronId
    ? sql`local_runtime_sessions.origin_cron_id = ${options.originCronId}`
    : undefined;
}

function archivedPredicate(archived: boolean | undefined): SqlFragment | undefined {
  return archived === undefined
    ? undefined
    : sql`local_runtime_sessions.archived = ${archived ? 1 : 0}`;
}

function listTypePredicate(options: SessionListOptions | SessionCountOptions): SqlFragment | undefined {
  return options.sessionType
    ? sql`local_runtime_sessions.session_type = ${options.sessionType}`
    : undefined;
}

function listVisibilityPredicate(
  options: SessionListOptions | SessionCountOptions,
): SqlFragment | undefined {
  return options.includeHidden === false
    ? sql`local_runtime_sessions.visibility <> 'hidden'`
    : undefined;
}

function includedKindsPredicate(kinds: SessionListOptions['includeSessionKinds']): SqlFragment | undefined {
  return kinds?.length
    ? sql`local_runtime_sessions.session_kind IN ${sql.in([...kinds])}`
    : undefined;
}

function excludedKindsPredicate(kinds: SessionListOptions['excludeSessionKinds']): SqlFragment | undefined {
  return kinds?.length
    ? sql`local_runtime_sessions.session_kind NOT IN ${sql.in([...kinds])}`
    : undefined;
}

function listSearchPredicate(options: SessionListOptions | SessionCountOptions): SqlFragment | undefined {
  const search = 'search' in options ? options.search?.trim().toLocaleLowerCase() : undefined;
  return search ? sessionSubstringPredicate(search) : undefined;
}

function startsWithPredicate(prefix: string | undefined): SqlFragment | undefined {
  return prefix
    ? sql`substr(local_runtime_sessions.purpose, 1, ${prefix.length}) = ${prefix}`
    : undefined;
}

function notStartsWithPredicate(prefix: string | undefined): SqlFragment | undefined {
  return prefix
    ? sql`(local_runtime_sessions.purpose IS NULL
        OR substr(local_runtime_sessions.purpose, 1, ${prefix.length}) <> ${prefix})`
    : undefined;
}

function sessionSubstringPredicate(search: string): SqlFragment {
  const value = `%${search}%`;
  return sql`(
    lower(local_runtime_sessions.session_id) LIKE ${value}
    OR lower(coalesce(local_runtime_sessions.agent_name, '')) LIKE ${value}
    OR lower(coalesce(local_runtime_sessions.title, '')) LIKE ${value}
    OR lower(coalesce(local_runtime_sessions.workspace_dir, '')) LIKE ${value}
    OR lower(coalesce(local_runtime_sessions.purpose, '')) LIKE ${value}
    OR lower(coalesce(local_runtime_sessions.status, '')) LIKE ${value}
    OR lower(coalesce(local_runtime_sessions.session_type, '')) LIKE ${value}
  )`;
}
