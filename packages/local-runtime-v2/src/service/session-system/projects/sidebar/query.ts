import { listInternalDefaultRootIds } from '../../shared/internal-default-roots.js';
import { projectListActivityExpression } from '../repo/activity.js';
import type { AppDb } from '../../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { projectListPositionExpression } from '../../shared/project-list-position.js';
import { decodeSessionRow, type SessionStorageRow } from '../../sessions/repo/codec.js';
import {
  SidebarQueryError,
  type SidebarEntry,
  type SidebarGroup,
  type SidebarQuery,
} from './contracts.js';
import {
  encodeObject,
  normalizeSidebarQuery,
  pageLimit,
  readCursor,
  type NormalizedSidebarQuery,
} from './context.js';
import {
  canonicalOwner,
  eligible,
  isDone,
  listedProjectPredicate,
  sidebarPredicate,
  sidebarProjectPredicate,
  tupleAfter,
  TRUSTED_IM_MARKER,
} from './predicate.js';

const PROJECT_COLUMNS = sql.literal(`
  project_id AS projectId,
  project_kind AS projectKind,
  workspace_dir AS workspaceDir,
  pinned AS pinned,
  hidden AS hidden,
  order_index AS orderIndex,
  recent_at_ms AS recentAtMs,
  session_count AS sessionCount,
  extra_data_json AS extraDataJson,
  created_at_ms AS createdAtMs,
  updated_at_ms AS updatedAtMs,
  display_name AS displayName,
  listed_at_ms AS listedAtMs
`);
const SESSION_COLUMNS = sql.literal(`
  local_runtime_sessions.session_id AS sessionId,
  local_runtime_sessions.record_json AS recordJson,
  local_runtime_sessions.updated_at_ms AS updatedAtMs,
  local_runtime_sessions.columnar_version AS columnarVersion,
  local_runtime_sessions.agent_name AS agentName,
  local_runtime_sessions.runtime AS runtime,
  local_runtime_sessions.session_type AS sessionType,
  local_runtime_sessions.status AS status,
  local_runtime_sessions.archived AS archived,
  local_runtime_sessions.visibility AS visibility,
  local_runtime_sessions.session_kind AS sessionKind,
  local_runtime_sessions.purpose AS purpose,
  local_runtime_sessions.purpose_kind AS purposeKind,
  local_runtime_sessions.origin_cron_id AS originCronId,
  local_runtime_sessions.parent_session_id AS parentSessionId,
  local_runtime_sessions.workspace_dir AS workspaceDir,
  local_runtime_sessions.project_workspace_dir AS projectWorkspaceDir,
  local_runtime_sessions.is_default_workspace AS isDefaultWorkspace,
  local_runtime_sessions.title AS title,
  local_runtime_sessions.created_at_ms AS createdAtMs,
  local_runtime_sessions.error_message AS errorMessage,
  local_runtime_sessions.error_code AS errorCode,
  local_runtime_sessions.extra_data_json AS extraDataJson,
  local_runtime_sessions.project_id AS projectId,
  local_runtime_sessions.history_relative_dir AS historyRelativeDir
`);

interface ProjectColumnsRow {
  readonly projectId: number;
  readonly projectKind: string;
  readonly workspaceDir: string | null;
  readonly pinned: number;
  readonly hidden: number;
  readonly orderIndex: number;
  readonly recentAtMs: number | null;
  readonly sessionCount: number;
  readonly extraDataJson: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly displayName: string | null;
  readonly listedAtMs: number | null;
  readonly latestActivityAtMs: number;
}
interface SidebarExtraProjectRow extends ProjectColumnsRow {
  readonly matchedCount: number;
}
interface SidebarProjectRow extends SidebarExtraProjectRow {
  readonly listPosition: number;
}
interface SidebarSessionProject {
  readonly projectId: number;
  readonly projectKind: string;
}
interface SidebarSessionJoinRow extends SessionStorageRow {
  readonly projectProjectId: number;
  readonly projectProjectKind: string;
  readonly done: unknown;
}
interface SidebarPreviewRow extends SidebarSessionJoinRow {
  readonly rank: number;
}
interface SidebarSessionRow {
  readonly record: SessionStorageRow;
  readonly project: SidebarSessionProject;
  readonly done: unknown;
}

function projectFromRow(row: ProjectColumnsRow) {
  return {
    projectId: row.projectId,
    projectKind: row.projectKind,
    workspaceDir: row.workspaceDir,
    pinned: row.pinned,
    hidden: row.hidden,
    orderIndex: row.orderIndex,
    recentAtMs: row.recentAtMs,
    latestActivityAtMs: row.latestActivityAtMs,
    sessionCount: row.sessionCount,
    extraDataJson: row.extraDataJson,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
    displayName: row.displayName,
    listedAtMs: row.listedAtMs,
  };
}

function sessionJoinFromRow(row: SidebarSessionJoinRow): SidebarSessionRow {
  return {
    record: row,
    project: { projectId: row.projectProjectId, projectKind: row.projectProjectKind },
    done: row.done,
  };
}

export class SidebarQueryService {
  constructor(
    private readonly db: AppDb,
    private readonly nowMs: () => number = Date.now,
    private readonly agentInternalWorkspaceDir?: (agentName: string) => string,
    private readonly bunnyCreatedSessionIds?: () => readonly string[],
  ) {}

  private normalizeQuery(input: SidebarQuery, rootAgentNames?: readonly string[]) {
    const internalRootIds = listInternalDefaultRootIds(this.db, this.agentInternalWorkspaceDir);
    return normalizeSidebarQuery(input, this.nowMs(), {
      internalRootIds,
      rootAgentNames,
      bunnyCreatedIds: this.bunnyCreatedSessionIds?.(),
    });
  }

  projects(input: SidebarQuery) {
    const q = this.normalizeQuery(input);
    const hasFilters = !!(
      q.types.length ||
      q.statuses.length ||
      q.agentNames.length ||
      q.activityDays
    );
    const limit = pageLimit(input.limit, 4);
    const sessionLimit = pageLimit(input.sessionLimit, 6);
    const last = readCursor(input.cursor, q, 'projects');
    return this.db.transaction((tx) => {
      const count = sql`(SELECT count(*) FROM local_runtime_sessions
        WHERE local_runtime_sessions.project_id = local_runtime_projects.project_id
          AND ${sidebarPredicate(q)})`;
      // Preview/count still exclude pinned sessions through sidebarPredicate.
      const isListedProject = listedProjectPredicate(tx, {
        internalRootIds: q.internalRootIds,
        query: q,
      });
      const projectConditions: (SqlFragment | undefined)[] = [
        sidebarProjectPredicate(q),
        hasFilters ? sql`sidebar_project_counts.total > 0` : isListedProject,
        tupleAfter(
          [
            sql`local_runtime_projects.pinned`,
            sql`local_runtime_projects.order_index`,
            projectListPositionExpression,
            sql`local_runtime_projects.project_id`,
          ],
          last,
          [true, false, true, false],
        ),
      ];
      const rows = tx.all<SidebarProjectRow>(sql`
        SELECT ${PROJECT_COLUMNS},
          ${projectListActivityExpression} AS latestActivityAtMs,
          coalesce(sidebar_project_counts.total, 0) AS matchedCount,
          ${projectListPositionExpression} AS listPosition
        FROM local_runtime_projects
        LEFT JOIN (
          SELECT local_runtime_sessions.project_id AS projectId, count(*) AS total
          FROM local_runtime_sessions
          INNER JOIN local_runtime_projects
            ON local_runtime_projects.project_id = local_runtime_sessions.project_id
          WHERE ${sidebarPredicate(q)}
          GROUP BY local_runtime_sessions.project_id
        ) AS sidebar_project_counts
          ON sidebar_project_counts.projectId = local_runtime_projects.project_id
        WHERE ${sql.and(projectConditions.filter((condition): condition is SqlFragment => condition !== undefined))}
        ORDER BY local_runtime_projects.pinned DESC,
          local_runtime_projects.order_index ASC,
          ${projectListPositionExpression} DESC,
          local_runtime_projects.project_id ASC
        LIMIT ${limit + 1}
      `);
      const page = rows.slice(0, limit);
      // Resolve selection by session ID, not by the current project page. Only the
      // first page may carry an extra group; later pages retain ordinary boundaries.
      const activeRowRaw = input.activeSessionId
        ? tx.get<SidebarSessionJoinRow>(sql`
            SELECT ${SESSION_COLUMNS},
              local_runtime_projects.project_id AS projectProjectId,
              local_runtime_projects.project_kind AS projectProjectKind,
              ${isDone} AS done
            FROM local_runtime_sessions
            INNER JOIN local_runtime_projects
              ON local_runtime_projects.project_id = local_runtime_sessions.project_id
            WHERE local_runtime_sessions.session_id = ${input.activeSessionId}
              AND ${sidebarPredicate(q)}
          `)
        : undefined;
      const activeRow = activeRowRaw ? sessionJoinFromRow(activeRowRaw) : undefined;
      const selectedProject = (() => {
        if (
          last ||
          !activeRow ||
          page.some((row) => row.projectId === activeRow.project.projectId)
        )
          return undefined;
        return tx.get<SidebarExtraProjectRow>(sql`
          SELECT ${PROJECT_COLUMNS},
            ${projectListActivityExpression} AS latestActivityAtMs,
            ${count} AS matchedCount
          FROM local_runtime_projects
          WHERE local_runtime_projects.project_id = ${activeRow.project.projectId}
        `);
      })();
      // The sidebar renders the default ("no project") bucket as its own section,
      // so the first page always carries it when it is listed. Like the selected
      // group it is an extra group: it never consumes a regular page slot or
      // moves the cursor, and later pages keep their ordinary boundaries.
      const defaultProject = (() => {
        if (
          last ||
          page.some((row) => row.projectKind === 'default') ||
          selectedProject?.projectKind === 'default'
        )
          return undefined;
        const conditions: SqlFragment[] = [
          sql`local_runtime_projects.project_kind = 'default'`,
          sidebarProjectPredicate(q),
          hasFilters ? sql`${count} > 0` : isListedProject,
        ];
        return tx.get<SidebarExtraProjectRow>(sql`
          SELECT ${PROJECT_COLUMNS},
            ${projectListActivityExpression} AS latestActivityAtMs,
            ${count} AS matchedCount
          FROM local_runtime_projects
          WHERE ${sql.and(conditions)}
        `);
      })();
      const extraRows = [defaultProject, selectedProject].filter(
        (row): row is NonNullable<typeof row> => row !== undefined,
      );
      const ids = [...page, ...extraRows].map((r) => r.projectId);
      const previews = new Map<number, SidebarEntry[]>();
      if (ids.length) {
        const entries = tx.all<SidebarPreviewRow>(sql`
          WITH sidebar_ranked AS (
            SELECT local_runtime_sessions.session_id AS id,
              row_number() OVER (
                PARTITION BY local_runtime_sessions.project_id
                ORDER BY local_runtime_sessions.updated_at_ms DESC,
                  local_runtime_sessions.created_at_ms DESC,
                  local_runtime_sessions.session_id ASC
              ) AS rank
            FROM local_runtime_sessions
            INNER JOIN local_runtime_projects
              ON local_runtime_projects.project_id = local_runtime_sessions.project_id
            WHERE ${sql.in('local_runtime_sessions.project_id', ids)}
              AND ${sidebarPredicate(q)}
          )
          SELECT ${SESSION_COLUMNS},
            local_runtime_projects.project_id AS projectProjectId,
            local_runtime_projects.project_kind AS projectProjectKind,
            ${isDone} AS done,
            sidebar_ranked.rank AS rank
          FROM sidebar_ranked
          INNER JOIN local_runtime_sessions ON local_runtime_sessions.session_id = sidebar_ranked.id
          INNER JOIN local_runtime_projects ON local_runtime_projects.project_id = local_runtime_sessions.project_id
          WHERE sidebar_ranked.rank <= ${sessionLimit + 1}
          ORDER BY sidebar_ranked.rank ASC
        `);
        for (const row of entries) {
          const list = previews.get(row.projectProjectId) ?? [];
          list.push(entry(sessionJoinFromRow(row), q));
          previews.set(row.projectProjectId, list);
        }
      }
      const groups: SidebarGroup[] = [...page, ...extraRows].map((row) => {
        const entries = previews.get(row.projectId) ?? [];
        const shown = entries.slice(0, sessionLimit);
        return {
          project: {
            ...projectFromRow(row),
            projectKind: row.projectKind as 'default' | 'workspace',
            pinned: !!row.pinned,
            hidden: !!row.hidden,
          },
          entries: shown,
          ...(activeRow?.project.projectId === row.projectId &&
          (selectedProject ||
            !shown.some((value) => value.session.sessionId === activeRow.record.sessionId))
            ? { activeEntry: entry(activeRow, q) }
            : {}),
          matchedCount: Number(row.matchedCount),
          hasMoreSessions: entries.length > sessionLimit,
          ...(entries.length > sessionLimit
            ? { nextSessionCursor: sessionCursor(q, shown.at(-1)!, row.projectId) }
            : {}),
        };
      });
      const tail = page.at(-1);
      return {
        groups,
        context: q.context,
        hasMore: rows.length > limit,
        ...(rows.length > limit && tail
          ? {
              nextCursor: cursor(q, 'projects', [
                tail.pinned,
                tail.orderIndex,
                Number(tail.listPosition),
                tail.projectId,
              ]),
            }
          : {}),
      };
    });
  }

  sessions(projectId: number | undefined, input: SidebarQuery) {
    if (projectId !== undefined && (!Number.isSafeInteger(projectId) || projectId <= 0))
      throw new SidebarQueryError('SIDEBAR_INVALID_FILTER', 'Invalid project');
    const q = this.normalizeQuery({ ...input, allProjects: projectId === undefined });
    const limit = pageLimit(input.limit, projectId === undefined ? 20 : 6);
    const last = readCursor(input.cursor, q, 'sessions', projectId);
    const conditions: (SqlFragment | undefined)[] = [
      projectId === undefined ? undefined : sql`local_runtime_sessions.project_id = ${projectId}`,
      sidebarPredicate(q, projectId !== undefined),
      tupleAfter(
        [
          sql`local_runtime_sessions.updated_at_ms`,
          sql`local_runtime_sessions.created_at_ms`,
          sql`local_runtime_sessions.session_id`,
        ],
        last,
        [true, true, false],
      ),
    ];
    const rows = this.db.all<SidebarSessionJoinRow>(sql`
      SELECT ${SESSION_COLUMNS},
        local_runtime_projects.project_id AS projectProjectId,
        local_runtime_projects.project_kind AS projectProjectKind,
        ${isDone} AS done
      FROM local_runtime_sessions
      INNER JOIN local_runtime_projects
        ON local_runtime_projects.project_id = local_runtime_sessions.project_id
      WHERE ${sql.and(conditions.filter((condition): condition is SqlFragment => condition !== undefined))}
      ORDER BY local_runtime_sessions.updated_at_ms DESC,
        local_runtime_sessions.created_at_ms DESC,
        local_runtime_sessions.session_id ASC
      LIMIT ${limit + 1}
    `);
    const entries = rows.slice(0, limit).map((row) => entry(sessionJoinFromRow(row), q));
    return {
      entries,
      context: q.context,
      hasMore: rows.length > limit,
      ...(rows.length > limit ? { nextCursor: sessionCursor(q, entries.at(-1)!, projectId) } : {}),
    };
  }

  agents(input: SidebarQuery, rootAgentNames: readonly string[] = []) {
    // Candidate owners come from eligible historical conversations, independently
    // of the current filters and the configured Agent roster.
    const q = this.normalizeQuery(
      { ...input, filter: { showBunnyCreatedSessions: true }, scope: undefined },
      rootAgentNames,
    );
    const last = readCursor(input.cursor, q, 'agents');
    const limit = pageLimit(input.limit, 50);
    const conditions: (SqlFragment | undefined)[] = [
      eligible(false, q.internalRootIds, false, q),
      // Unconfigured legacy CLI roots alone are not evidence of a usable Agent.
      // Preserve real branch tasks, configured roots and explicit Desktop/IM roots.
      sql`(local_runtime_sessions.session_type <> 'root'
        OR ${canonicalOwner} IN (SELECT value FROM json_each(${JSON.stringify(rootAgentNames)}))
        OR json_extract(local_runtime_sessions.record_json, '$.runLocation') IS NOT NULL
        OR local_runtime_sessions.purpose = ${TRUSTED_IM_MARKER}
        OR substr(local_runtime_sessions.purpose, -${TRUSTED_IM_MARKER.length + 1}) = ${`\n${TRUSTED_IM_MARKER}`})`,
      sql`length(trim(${canonicalOwner})) > 0`,
      last ? sql`${canonicalOwner} > ${last[0]}` : undefined,
    ];
    const rows = this.db.all<{ name: string }>(sql`
      SELECT ${canonicalOwner} AS name
      FROM local_runtime_sessions
      INNER JOIN local_runtime_projects
        ON local_runtime_projects.project_id = local_runtime_sessions.project_id
      WHERE ${sql.and(conditions.filter((condition): condition is SqlFragment => condition !== undefined))}
      GROUP BY ${canonicalOwner}
      ORDER BY ${canonicalOwner} ASC
      LIMIT ${limit + 1}
    `);
    return {
      names: rows.slice(0, limit).map((r) => r.name),
      context: q.context,
      hasMore: rows.length > limit,
      ...(rows.length > limit ? { nextCursor: cursor(q, 'agents', [rows[limit - 1]!.name]) } : {}),
    };
  }

  get(sessionId: string, bindingIds: readonly string[], cronTargetIds: readonly string[] = []) {
    if (!sessionId?.trim())
      throw new SidebarQueryError('SIDEBAR_INVALID_FILTER', 'Session required');
    const q = this.normalizeQuery({
      bindingIds,
      cronTargetIds,
      filter: { showBunnyCreatedSessions: true },
    });
    const row = this.db.get<SidebarSessionJoinRow>(sql`
      SELECT ${SESSION_COLUMNS},
        local_runtime_projects.project_id AS projectProjectId,
        local_runtime_projects.project_kind AS projectProjectKind,
        ${isDone} AS done
      FROM local_runtime_sessions
      INNER JOIN local_runtime_projects
        ON local_runtime_projects.project_id = local_runtime_sessions.project_id
      WHERE local_runtime_sessions.session_id = ${sessionId}
        AND ${eligible(false, q.internalRootIds, false, q)}
    `);
    if (!row) {
      const exists = this.db.get<{ id: string }>(sql`
        SELECT local_runtime_sessions.session_id AS id
        FROM local_runtime_sessions
        WHERE local_runtime_sessions.session_id = ${sessionId}
      `);
      throw new SidebarQueryError(
        exists ? 'SIDEBAR_SESSION_NOT_OPENABLE' : 'SESSION_NOT_FOUND',
        'Session is not available',
        exists ? 403 : 404,
      );
    }
    return entry(sessionJoinFromRow(row), q);
  }
}
function cursor(q: NormalizedSidebarQuery, kind: string, last: unknown[], projectId?: number) {
  return encodeObject({
    v: 1,
    context: q.context,
    kind,
    last,
    ...(projectId === undefined ? {} : { projectId }),
  });
}
function sessionCursor(q: NormalizedSidebarQuery, value: SidebarEntry, projectId?: number) {
  const session = value.session;
  return cursor(
    q,
    'sessions',
    [session.updatedAtMs, session.createdAtMs, session.sessionId],
    projectId,
  );
}
function entry(row: SidebarSessionRow, q: NormalizedSidebarQuery): SidebarEntry {
  const session = decodeSessionRow(row.record);
  return {
    session,
    done: !!row.done,
    types: [
      row.project.projectKind === 'default' ? 'chat' : 'task',
      ...(session.sessionKind === 'cron' || q.cronTargetIds.includes(session.sessionId)
        ? ['cron']
        : []),
      ...(session.sessionKind === 'channel' ||
      q.bindingIds.includes(session.sessionId) ||
      (session.sessionType === 'root' &&
        session.sessionKind === 'conversation' &&
        (session.purpose === TRUSTED_IM_MARKER ||
          session.purpose?.endsWith(`\n${TRUSTED_IM_MARKER}`)))
        ? ['im']
        : []),
    ],
  };
}
