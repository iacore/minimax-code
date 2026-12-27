import type { AppDb } from '../../../infra/db/client.js';
import { readPreferenceValue, upsertPreferenceValue } from '../../../infra/db/preference-values.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import { listInternalDefaultRootIds } from '../shared/internal-default-roots.js';
import { recordProjectRemoval } from '../shared/project-removal.js';
import { eligible } from './sidebar/predicate.js';

/**
 * Completion marker of the one-time archived-project sidebar baseline. Its
 * presence alone means "already applied"; the payload is kept for diagnosis.
 */
const ARCHIVED_PROJECT_SIDEBAR_BASELINE_KEY = 'archived-project-sidebar-baseline';

const PROJECT_COLUMNS = sql.literal(`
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

export interface ArchivedProjectSidebarBaselineSummary {
  readonly applied: boolean;
  readonly hiddenProjectIds: readonly number[];
}

/** Diagnostics deliberately expose project ids and never workspace paths. */
export interface ArchivedProjectSidebarBaselineDiagnostics {
  reportSummary(summary: ArchivedProjectSidebarBaselineSummary): void;
  reportFailure(error: string): void;
}

export interface ArchivedProjectSidebarBaselineInput {
  readonly db: AppDb;
  readonly nowMs: () => number;
  readonly agentInternalWorkspaceDir: (agentName: string) => string;
  /** Pinned project ids from the Pin owner; pinned projects are never hidden. */
  readonly pinnedProjectIds: () => Promise<readonly number[]>;
  readonly diagnostics?: ArchivedProjectSidebarBaselineDiagnostics;
}

/**
 * Older builds dropped a workspace project from the sidebar once all of its
 * conversations were archived; the sidebar now keeps it until it is removed.
 * Run once per database, this records those already-vanished projects as
 * removed so an upgrade does not resurface them. Pinned projects are left
 * untouched. A failure leaves the marker unset, so the next startup retries.
 */
export async function applyArchivedProjectSidebarBaseline(
  input: ArchivedProjectSidebarBaselineInput,
): Promise<ArchivedProjectSidebarBaselineSummary> {
  try {
    if (readPreferenceValue(input.db, ARCHIVED_PROJECT_SIDEBAR_BASELINE_KEY) !== undefined) {
      return report(input, { applied: false, hiddenProjectIds: [] });
    }
    const pinnedProjectIds = new Set(await input.pinnedProjectIds());
    const summary = input.db.transaction(
      (tx) => {
        if (readPreferenceValue(tx, ARCHIVED_PROJECT_SIDEBAR_BASELINE_KEY) !== undefined) {
          return { applied: false, hiddenProjectIds: [] };
        }
        const nowMs = input.nowMs();
        const internalRootIds = listInternalDefaultRootIds(tx, input.agentInternalWorkspaceDir);
        const vanished = tx
          .all<ProjectRow>(
            sql`SELECT ${PROJECT_COLUMNS} FROM local_runtime_projects
              WHERE project_kind = 'workspace' AND hidden = 0 AND pinned = 0
                AND ${hasSidebarSession(internalRootIds, true)}
                AND NOT ${hasSidebarSession(internalRootIds, false)}`,
          )
          .filter((project) => !pinnedProjectIds.has(project.projectId));
        for (const project of vanished) {
          recordProjectRemoval(tx, project, nowMs);
          tx.run(
            sql`UPDATE local_runtime_projects SET hidden = 1, updated_at_ms = ${nowMs}
              WHERE project_id = ${project.projectId}`,
          );
        }
        const hiddenProjectIds = vanished.map((project) => project.projectId);
        upsertPreferenceValue(tx, ARCHIVED_PROJECT_SIDEBAR_BASELINE_KEY, {
          completedAtMs: nowMs,
          hiddenProjectIds,
        });
        return { applied: true, hiddenProjectIds };
      },
      { behavior: 'immediate' },
    );
    return report(input, summary);
  } catch (error) {
    input.diagnostics?.reportFailure(error instanceof Error ? error.message : String(error));
    return { applied: false, hiddenProjectIds: [] };
  }
}

function report(
  input: ArchivedProjectSidebarBaselineInput,
  summary: ArchivedProjectSidebarBaselineSummary,
): ArchivedProjectSidebarBaselineSummary {
  input.diagnostics?.reportSummary(summary);
  return summary;
}

/** Same eligibility as the sidebar project list, optionally counting archived sessions. */
function hasSidebarSession(
  internalRootIds: readonly string[],
  includeArchived: boolean,
): SqlFragment {
  return sql`EXISTS (
    SELECT 1 FROM local_runtime_sessions
    WHERE local_runtime_sessions.project_id = local_runtime_projects.project_id
      AND ${eligible(false, internalRootIds, includeArchived)}
    LIMIT 1
  )`;
}
