import path from 'node:path';
import { DEFAULT_PROJECT_ORDER_INDEX } from '../../../../infra/db/schema/projects.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { canonicalProjectWorkspaceDir } from '../../shared/workspace.js';
import { listedFirstValues, moveProjectInList } from '../../shared/project-list-position.js';
import {
  recordProjectRemoval,
  restoreSessionAfterProjectRemoval,
} from '../../shared/project-removal.js';
import { eligible } from '../sidebar/predicate.js';
import { sessionAgentNamePredicate } from '../../sessions/repo/agent-name-predicate.js';
import { projectTaskRootPredicate } from '../../sessions/repo/filters.js';
import type {
  ProjectListOptions,
  ProjectMetadataUpdate,
  ProjectRecentOptions,
  ProjectRepository,
  ProjectRepositoryOptions,
  ProjectRecord,
} from './contract.js';
import {
  decodeProjectCursor,
  normalizeProjectLimit,
  projectPageFromRows,
  type CatalogProjectCursor,
  type ProjectPageKind,
  type RecentProjectCursor,
} from './pagination.js';

import {
  channelProjectPredicate,
  explicitWorkspaceProjectPredicate,
  projectActivityExpression,
  projectListActivityExpression,
} from './activity.js';

interface ProjectRow {
  readonly projectId: number;
  readonly projectKind: string;
  readonly workspaceDir: string | null;
  readonly pinned: number;
  readonly hidden: number;
  readonly orderIndex: number;
  readonly recentAtMs: number | null;
  readonly latestActivityAtMs: number;
  readonly sessionCount: number;
  readonly extraDataJson: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly displayName: string | null;
  readonly listedAtMs: number | null;
}

const PROJECT_BASE_COLUMNS = sql.literal(`
  project_id AS projectId,
  project_kind AS projectKind,
  workspace_dir AS workspaceDir,
  pinned AS pinned,
  hidden AS hidden,
  order_index AS orderIndex,
  recent_at_ms AS recentAtMs,
  extra_data_json AS extraDataJson,
  created_at_ms AS createdAtMs,
  updated_at_ms AS updatedAtMs,
  display_name AS displayName,
  listed_at_ms AS listedAtMs
`);
const PROJECT_TABLE_COLUMNS = sql.literal(`
  project_id AS projectId,
  project_kind AS projectKind,
  workspace_dir AS workspaceDir,
  pinned AS pinned,
  hidden AS hidden,
  order_index AS orderIndex,
  recent_at_ms AS recentAtMs,
  latest_activity_at_ms AS latestActivityAtMs,
  session_count AS sessionCount,
  extra_data_json AS extraDataJson,
  created_at_ms AS createdAtMs,
  updated_at_ms AS updatedAtMs,
  display_name AS displayName,
  listed_at_ms AS listedAtMs
`);
const PROJECT_SELECTION_COLUMNS = sql`${PROJECT_BASE_COLUMNS},
  ${projectActivityExpression} AS latestActivityAtMs,
  session_count + (
    SELECT COUNT(*) FROM local_runtime_sessions
    WHERE ${channelProjectPredicate} AND local_runtime_sessions.parent_session_id IS NULL
  ) AS sessionCount`;

export function createProjectRepository(options: ProjectRepositoryOptions): ProjectRepository {
  return new DrizzleProjectRepository(options);
}
class DrizzleProjectRepository implements ProjectRepository {
  constructor(private readonly options: ProjectRepositoryOptions) {}
  private async privateRoots(): Promise<readonly string[]> {
    return (await this.options.privateWorkspaceRoots?.())?.map((root) => path.resolve(root)) ?? [];
  }
  private async isPrivateDirectory(dir: string): Promise<boolean> {
    const resolved = path.resolve(dir);
    return (await this.privateRoots()).some(
      (root) => resolved === root || resolved.startsWith(root + path.sep),
    );
  }
  private async userProjectPredicate(): Promise<SqlFragment | undefined> {
    const roots = (await this.privateRoots()).map((root) => root.replaceAll('\\', '/'));
    if (roots.length === 0) return undefined;
    return sql.and(
      roots.map(
        (root) =>
          sql`(workspace_dir IS NULL OR (replace(workspace_dir, char(92), '/') <> ${root} AND substr(replace(workspace_dir, char(92), '/'), 1, ${root.length + 1}) <> ${`${root}/`}))`,
      ),
    );
  }
  async getById(projectId: number) {
    const row = this.options.db.get<ProjectRow>(
      sql`SELECT ${PROJECT_SELECTION_COLUMNS} FROM local_runtime_projects WHERE project_id = ${projectId}`,
    );
    return decode(row);
  }
  async getSessionProjectId(sessionId: string) {
    return (
      this.options.db.get<{ projectId: number | null }>(
        sql`SELECT project_id AS projectId FROM local_runtime_sessions WHERE session_id = ${sessionId}`,
      )?.projectId ?? undefined
    );
  }
  /**
   * Reads the Project a directory keys, including one under a private workspace root.
   *
   * The private rule governs creation (`ensureByWorkspaceDir`) and the lists
   * (`userProjectPredicate`), not this read. A row that exists is the Project the sidebar
   * shows and offers 「移除项目」/「置顶」/改名 on, and those writes are keyed by directory:
   * pretending the row is absent sends them to the default Project instead of the named one.
   */
  async getByWorkspaceDir(workspaceDir: string) {
    const canonical = canonicalProjectWorkspaceDir(workspaceDir);
    if (!canonical) return undefined;
    const row = this.options.db.get<ProjectRow>(
      sql`SELECT ${PROJECT_SELECTION_COLUMNS} FROM local_runtime_projects WHERE workspace_dir = ${canonical}`,
    );
    return decode(row);
  }
  async getDefault() {
    const row = this.options.db.get<ProjectRow>(
      sql`SELECT ${PROJECT_SELECTION_COLUMNS} FROM local_runtime_projects WHERE project_kind = 'default'`,
    );
    return decode(row);
  }
  async ensureByWorkspaceDir(workspaceDir: string, nowMs: number) {
    const canonical = canonicalProjectWorkspaceDir(workspaceDir);
    if (!canonical) return undefined;
    if (await this.isPrivateDirectory(canonical)) return this.ensureDefault(nowMs);
    this.options.db.run(sql`
      INSERT INTO local_runtime_projects (project_kind, workspace_dir, created_at_ms, updated_at_ms)
      VALUES ('workspace', ${canonical}, ${nowMs}, ${nowMs})
      ON CONFLICT DO NOTHING
    `);
    return this.getByWorkspaceDir(canonical);
  }
  async ensureDefault(nowMs: number) {
    this.options.db.run(sql`
      INSERT INTO local_runtime_projects (project_kind, workspace_dir, created_at_ms, updated_at_ms)
      VALUES ('default', NULL, ${nowMs}, ${nowMs})
      ON CONFLICT DO NOTHING
    `);
    const value = await this.getDefault();
    if (!value) throw new Error('Default Project was not created');
    return value;
  }
  async listPage(options: ProjectListOptions) {
    const userProjects = await this.userProjectPredicate();
    const includeHiddenProjects =
      options.includeHiddenProjects === true || options.includeHidden === true;
    const kind: ProjectPageKind = includeHiddenProjects ? 'catalog-all' : 'catalog-visible';
    const cursor = decodeProjectCursor(options.cursor, kind);
    const limit = normalizeProjectLimit(options.limit);
    const conditions: (SqlFragment | undefined)[] = [
      userProjects,
      includeHiddenProjects ? undefined : sql`local_runtime_projects.hidden = 0`,
      projectSessionCountPredicate(options, sql`project_root_counts.total`),
      cursor?.kind === 'catalog-visible' || cursor?.kind === 'catalog-all'
        ? catalogCursorPredicate(cursor)
        : undefined,
    ];
    const values = this.options.db
      .all<ProjectRow & { readonly filteredSessionCount: number; readonly listActivityAtMs: number }>(
        sql`
          SELECT ${PROJECT_TABLE_COLUMNS},
            coalesce(project_root_counts.total, 0) AS filteredSessionCount,
            ${projectListActivityExpression} AS listActivityAtMs
          FROM local_runtime_projects
          LEFT JOIN (
            SELECT local_runtime_sessions.project_id AS projectId, count(*) AS total
            FROM local_runtime_sessions
            WHERE ${projectRootPredicate(options)}
            GROUP BY local_runtime_sessions.project_id
          ) AS project_root_counts
            ON project_root_counts.projectId = local_runtime_projects.project_id
          ${whereClause(conditions)}
          ORDER BY local_runtime_projects.pinned DESC,
            local_runtime_projects.order_index ASC,
            ${projectListActivityExpression} DESC,
            local_runtime_projects.project_id ASC
          LIMIT ${limit + 1}
        `,
      )
      .map((row) => {
        const { filteredSessionCount, listActivityAtMs, ...project } = row;
        return {
          ...requiredDecode(project),
          sessionCount: Number(filteredSessionCount),
          latestActivityAtMs: listActivityAtMs,
        };
      });
    return projectPageFromRows(values, limit, kind);
  }
  async listRecent(options: ProjectRecentOptions) {
    const userProjects = await this.userProjectPredicate();
    const cursor = decodeProjectCursor(options.cursor, 'recent');
    const limit = normalizeProjectLimit(options.limit);
    const conditions: (SqlFragment | undefined)[] = [
      userProjects,
      sql`local_runtime_projects.recent_at_ms IS NOT NULL`,
      cursor?.kind === 'recent' ? recentCursorPredicate(cursor) : undefined,
    ];
    const values = this.options.db
      .all<ProjectRow>(
        sql`
          SELECT ${PROJECT_SELECTION_COLUMNS}
          FROM local_runtime_projects
          ${whereClause(conditions)}
          ORDER BY local_runtime_projects.recent_at_ms DESC, local_runtime_projects.project_id ASC
          LIMIT ${limit + 1}
        `,
      )
      .map(requiredDecode);
    return projectPageFromRows(values, limit, 'recent');
  }
  async setIcon(projectId: number, iconJson: string, nowMs: number) {
    return this.setMetadata(projectId, { iconJson }, nowMs);
  }
  async setDisplayName(projectId: number, displayName: string | null, nowMs: number) {
    return this.setMetadata(projectId, { displayName }, nowMs);
  }
  async setMetadata(projectId: number, metadata: ProjectMetadataUpdate, nowMs: number) {
    // Metadata and any legacy removal boundary are committed together;
    // updatedAt advances once and other metadata remains unchanged.
    const { displayName, iconJson, boundMiniAppJson, workspaceRoots, unhide, relist } = metadata;
    if (
      displayName === undefined &&
      iconJson === undefined &&
      boundMiniAppJson === undefined &&
      workspaceRoots === undefined &&
      !unhide &&
      !relist
    ) {
      return this.getById(projectId);
    }
    const extraDataPaths: SqlFragment[] = [];
    if (iconJson !== undefined) extraDataPaths.push(sql`'$.projectIcon', json(${iconJson})`);
    if (workspaceRoots !== undefined) {
      extraDataPaths.push(
        sql`'$.workspaceRoots', json(${JSON.stringify(workspaceRoots)})`,
      );
    }
    if (boundMiniAppJson !== undefined) {
      extraDataPaths.push(sql`'$.boundMiniApp', json(${boundMiniAppJson})`);
    }
    this.options.db.transaction(
      (tx) => {
        if (unhide) {
          const project = tx.get<ProjectRow>(
            sql`SELECT ${PROJECT_TABLE_COLUMNS} FROM local_runtime_projects WHERE project_id = ${projectId}`,
          );
          if (project?.hidden && !JSON.parse(project.extraDataJson).sidebarRemoval) {
            recordProjectRemoval(tx, project, project.updatedAtMs);
          }
        }
        const assignments: SqlFragment[] = [];
        if (extraDataPaths.length > 0) {
          assignments.push(
            sql`extra_data_json = json_set(extra_data_json, ${sql.join(', ', false)(extraDataPaths)})`,
          );
        }
        if (displayName !== undefined) {
          assignments.push(sql`display_name = ${displayName}`);
        }
        if (relist || unhide) {
          const listed = listedFirstValues(tx, nowMs, { unhide });
          assignments.push(sql`listed_at_ms = ${listed.listedAtMs}`);
          if (listed.hidden !== undefined) assignments.push(sql`hidden = ${listed.hidden}`);
        }
        assignments.push(sql`updated_at_ms = max(updated_at_ms + 1, ${nowMs})`);
        tx.run(
          sql`UPDATE local_runtime_projects
            SET ${sql.join(', ', false)(assignments)}
            WHERE project_id = ${projectId}`,
        );
      },
      { behavior: 'immediate' },
    );
    return this.getById(projectId);
  }
  async setPinned(projectId: number, pinned: boolean, nowMs: number) {
    return this.update(projectId, {
      pinned: pinned ? 1 : 0,
      ...(pinned ? {} : { orderIndex: DEFAULT_PROJECT_ORDER_INDEX }),
      updatedAtMs: nowMs,
    });
  }
  async setHidden(projectId: number, hidden: boolean, nowMs: number) {
    this.options.db.transaction(
      (tx) => {
        const project = tx.get<{ projectId: number; hidden: number }>(
          sql`SELECT project_id AS projectId, hidden AS hidden
            FROM local_runtime_projects WHERE project_id = ${projectId}`,
        );
        if (!project) return;
        if (hidden) recordProjectRemoval(tx, project, nowMs);
        const assignments: SqlFragment[] = [];
        if (!hidden && project.hidden) {
          const listed = listedFirstValues(tx, nowMs, { unhide: true });
          assignments.push(sql`listed_at_ms = ${listed.listedAtMs}`);
          if (listed.hidden !== undefined) assignments.push(sql`hidden = ${listed.hidden}`);
        } else {
          assignments.push(sql`hidden = ${hidden ? 1 : 0}`);
        }
        assignments.push(sql`updated_at_ms = ${nowMs}`);
        tx.run(
          sql`UPDATE local_runtime_projects
            SET ${sql.join(', ', false)(assignments)}
            WHERE project_id = ${projectId}`,
        );
      },
      { behavior: 'immediate' },
    );
    return this.getById(projectId);
  }
  async restoreSessionAfterRemoval(sessionId: string, nowMs: number) {
    return this.options.db.transaction(
      (tx) =>
        restoreSessionAfterProjectRemoval(tx, sessionId, nowMs, () =>
          Boolean(
            tx.get<{ id: string }>(
              sql`SELECT local_runtime_sessions.session_id AS id
                FROM local_runtime_sessions
                INNER JOIN local_runtime_projects
                  ON local_runtime_projects.project_id = local_runtime_sessions.project_id
                WHERE local_runtime_sessions.session_id = ${sessionId}
                  AND ${eligible(true)}`,
            ),
          ),
        ),
      { behavior: 'immediate' },
    );
  }
  async putOrder(projectIds: readonly number[], nowMs: number) {
    this.options.db.transaction(
      (tx) =>
        projectIds.forEach((projectId, orderIndex) => {
          tx.run(
            sql`UPDATE local_runtime_projects
              SET pinned = 1, order_index = ${orderIndex}, updated_at_ms = ${nowMs}
              WHERE project_id = ${projectId}`,
          );
        }),
      { behavior: 'immediate' },
    );
  }
  async moveListed(projectId: number, afterProjectId: number | null, nowMs: number) {
    this.options.db.transaction((tx) => moveProjectInList(tx, projectId, afterProjectId, nowMs), {
      behavior: 'immediate',
    });
    return this.getById(projectId);
  }
  async touchRecent(projectId: number, nowMs: number) {
    return this.update(projectId, { recentAtMs: nowMs, updatedAtMs: nowMs });
  }
  private async update(
    projectId: number,
    fields: {
      readonly pinned?: number;
      readonly orderIndex?: number;
      readonly recentAtMs?: number;
      readonly updatedAtMs?: number;
    },
  ) {
    const assignments: SqlFragment[] = [];
    if (fields.pinned !== undefined) assignments.push(sql`pinned = ${fields.pinned}`);
    if (fields.orderIndex !== undefined)
      assignments.push(sql`order_index = ${fields.orderIndex}`);
    if (fields.recentAtMs !== undefined)
      assignments.push(sql`recent_at_ms = ${fields.recentAtMs}`);
    if (fields.updatedAtMs !== undefined)
      assignments.push(sql`updated_at_ms = ${fields.updatedAtMs}`);
    if (assignments.length > 0) {
      this.options.db.run(
        sql`UPDATE local_runtime_projects
          SET ${sql.join(', ', false)(assignments)}
          WHERE project_id = ${projectId}`,
      );
    }
    return this.getById(projectId);
  }
}

const DEFAULT_PROJECT_SESSION_FILTER = {
  archived: false,
  includeHidden: false,
  excludeInternalTreeSessions: true,
} as const;

function projectRootPredicate(options: ProjectListOptions): SqlFragment {
  const conditions: (SqlFragment | undefined)[] = [
    sql`local_runtime_sessions.columnar_version = 3`,
    sql`local_runtime_sessions.project_id IS NOT NULL`,
    sessionAgentNamePredicate(options.agentName),
    projectTaskRootPredicate(options.sessionFilter ?? DEFAULT_PROJECT_SESSION_FILTER),
  ];
  return sql.and(conditions.filter((condition): condition is SqlFragment => condition !== undefined));
}

/** Undefined when empty projects are listed too. */
function projectSessionCountPredicate(
  options: ProjectListOptions,
  sessionCountExpression: SqlFragment,
): SqlFragment | undefined {
  if (options.includeEmptyProjects === true) return undefined;
  return hasSessionFilter(options)
    ? sql`${sessionCountExpression} > 0`
    : sql`(${sessionCountExpression} > 0 OR ${explicitWorkspaceProjectPredicate})`;
}

/** Agent or purpose scoping lists only projects that have matching conversations. */
function hasSessionFilter(options: ProjectListOptions): boolean {
  const filter = options.sessionFilter;
  return Boolean(
    options.agentName ||
    filter?.archived === true ||
    filter?.includeSessionKinds?.length ||
    filter?.excludeSessionKinds?.length ||
    filter?.includePurposePrefix ||
    filter?.excludePurposePrefix,
  );
}

function catalogCursorPredicate(cursor: CatalogProjectCursor): SqlFragment {
  const pinned = cursor.pinned ? 1 : 0;
  return sql`(
    local_runtime_projects.pinned < ${pinned}
    OR (local_runtime_projects.pinned = ${pinned} AND local_runtime_projects.order_index > ${cursor.orderIndex})
    OR (local_runtime_projects.pinned = ${pinned} AND local_runtime_projects.order_index = ${cursor.orderIndex} AND ${projectListActivityExpression} < ${cursor.latestActivityAtMs})
    OR (local_runtime_projects.pinned = ${pinned} AND local_runtime_projects.order_index = ${cursor.orderIndex} AND ${projectListActivityExpression} = ${cursor.latestActivityAtMs} AND local_runtime_projects.project_id > ${cursor.projectId})
  )`;
}

function recentCursorPredicate(cursor: RecentProjectCursor): SqlFragment {
  return sql`(
    local_runtime_projects.recent_at_ms < ${cursor.recentAtMs}
    OR (local_runtime_projects.recent_at_ms = ${cursor.recentAtMs} AND local_runtime_projects.project_id > ${cursor.projectId})
  )`;
}
function whereClause(conditions: readonly (SqlFragment | undefined)[]): SqlFragment {
  const active = conditions.filter((condition): condition is SqlFragment => condition !== undefined);
  return active.length > 0 ? sql`WHERE ${sql.and(active)}` : sql.literal('');
}
function decode(row: ProjectRow | undefined): ProjectRecord | undefined {
  return row ? requiredDecode(row) : undefined;
}
function requiredDecode(row: ProjectRow): ProjectRecord {
  return {
    ...row,
    projectKind: row.projectKind === 'default' ? 'default' : 'workspace',
    pinned: row.pinned === 1,
    hidden: row.hidden === 1,
  };
}
