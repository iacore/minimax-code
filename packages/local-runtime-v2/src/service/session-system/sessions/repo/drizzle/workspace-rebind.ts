import type { AppDb } from '../../../../../infra/db/client.js';
import { sql } from '../../../../../infra/db/sql.js';
import {
  decodeSessionAgentDefinition,
  isCurrentSessionAgentDefinition,
  serializeSessionAgentDefinition,
  withCurrentSessionAgentDefinitionProject,
} from '../agent-binding.js';
import type { SessionRecord, SessionWorkspaceRebind } from '../contract.js';

/**
 * The record of a Session that now works in another folder. The stored Project hint and run
 * location describe the old folder, so both go and the Project is derived from the new folder
 * again. The activity time stays: moving a task is not activity.
 */
export function rebindSessionRecordWorkspace(
  current: SessionRecord,
  target: SessionWorkspaceRebind,
): SessionRecord {
  return {
    ...current,
    workspaceDir: target.workspaceDir,
    isDefaultWorkspace: target.isDefaultWorkspace,
    projectWorkspaceDir: undefined,
    runLocation: undefined,
  };
}

/**
 * Runs inside the Session row transaction, so a frozen definition never keeps naming the old
 * folder. A V1 (Task-only) definition predates the Project field and has nothing to rebind.
 */
export function rebindSessionAgentDefinitionProject(
  db: AppDb,
  sessionId: string,
  target: SessionWorkspaceRebind,
): void {
  const row = db.get<{ sessionId: string; definitionJson: string }>(
    sql`SELECT session_id AS sessionId, definition_json AS definitionJson
      FROM local_runtime_session_agent_definitions WHERE session_id = ${sessionId}`,
  );
  if (!row) return;
  const current = decodeSessionAgentDefinition(row);
  if (!isCurrentSessionAgentDefinition(current.definition)) return;
  const rebound = withCurrentSessionAgentDefinitionProject(current, {
    workspaceDir: target.workspaceDir,
    isDefaultWorkspace: target.isDefaultWorkspace,
  });
  db.run(
    sql`UPDATE local_runtime_session_agent_definitions
      SET definition_json = ${serializeSessionAgentDefinition(rebound).definitionJson}
      WHERE session_id = ${sessionId}`,
  );
}
