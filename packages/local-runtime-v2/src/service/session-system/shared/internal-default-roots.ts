import { TRUSTED_LEGACY_IM_ROOT_PURPOSE_MARKER } from '@mavis/conversation-contract';
import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';
import { isAgentInternalDefaultWorkspaceDir } from './workspace.js';

/** 侧栏与归档共用内部默认主会话识别，在计数与分页前排除。 */
export function listInternalDefaultRootIds(
  db: AppDb,
  agentInternalWorkspaceDir?: (agentName: string) => string,
): string[] {
  // Inspect only root identity metadata, before SQL counting/pagination. Older
  // Agent roots may lack isDefaultWorkspace, so compare against runtime-owned
  // paths using the same canonical/legacy recognition as workspace assignment.
  const roots = db.all<{
    readonly id: string;
    readonly agentName: string | null;
    readonly workspaceDir: string | null;
    readonly defaultWorkspace: number;
    readonly purpose: string | null;
    readonly runLocation: unknown;
  }>(
    sql`SELECT session_id AS id, agent_name AS agentName, workspace_dir AS workspaceDir,
        is_default_workspace AS defaultWorkspace, purpose,
        json_extract(extra_data_json, '$.runLocation') AS runLocation
      FROM local_runtime_sessions
      WHERE session_type = 'root' AND session_kind = 'conversation'`,
  );
  const internalRootIds = roots.flatMap((root) => {
    const trustedIm =
      root.purpose === TRUSTED_LEGACY_IM_ROOT_PURPOSE_MARKER ||
      root.purpose?.endsWith(`\n${TRUSTED_LEGACY_IM_ROOT_PURPOSE_MARKER}`);
    if (trustedIm || root.runLocation != null) return [];
    const internal =
      root.defaultWorkspace === 1 ||
      (!!root.agentName &&
        !!agentInternalWorkspaceDir &&
        isAgentInternalDefaultWorkspaceDir(
          root.workspaceDir ?? undefined,
          agentInternalWorkspaceDir(root.agentName),
          root.agentName,
        ));
    return internal ? [root.id] : [];
  });
  return internalRootIds;
}
