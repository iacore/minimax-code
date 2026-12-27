import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';
import { decodeSessionRow, type SessionStorageRow } from './repo/drizzle/codec.js';
import { isTaskSession } from './repo/drizzle/normalization.js';

/**
 * Narrow Session ownership facts used by execution-admission policies.
 *
 * Classification deliberately goes through the persisted Session decoder so
 * pre-session-kind Task rows retain the same legacy-purpose behavior as the
 * rest of SessionSystem.
 */
export interface TaskExecutionAdmissionCapability {
  taskParentIdInTransaction(db: AppDb, sessionId: string): string | undefined;
  taskChildrenForCandidatesInTransaction(
    db: AppDb,
    candidateSessionIds: readonly string[],
  ): readonly TaskExecutionChild[];
  taskChildrenForCandidates(
    candidateSessionIds: readonly string[],
  ): Promise<readonly TaskExecutionChild[]>;
  taskChildIdsForCandidatesInTransaction(
    db: AppDb,
    input: {
      readonly parentSessionId: string;
      readonly candidateSessionIds: readonly string[];
    },
  ): readonly string[];
  taskSiblingIdsForCandidates(
    sessionId: string,
    candidateSessionIds: readonly string[],
  ): Promise<readonly string[]>;
}

export interface CreateTaskExecutionAdmissionCapabilityOptions {
  readonly db: AppDb;
}

export interface TaskExecutionChild {
  readonly sessionId: string;
  readonly parentSessionId: string;
}

export function createTaskExecutionAdmissionCapability(
  options: CreateTaskExecutionAdmissionCapabilityOptions,
): TaskExecutionAdmissionCapability {
  const taskParentIdInTransaction = (db: AppDb, sessionId: string): string | undefined => {
    const row = db.get<SessionStorageRow>(
      sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
        WHERE session_id = ${sessionId} AND columnar_version = 3`,
    );
    if (!row) return undefined;
    const session = decodeSessionRow(row);
    return isTaskSession(session) ? (session.parentSessionId ?? undefined) : undefined;
  };

  const taskChildrenForCandidatesInTransaction = (
    db: AppDb,
    candidateSessionIds: readonly string[],
  ): readonly TaskExecutionChild[] => {
    const candidateIds = [...new Set(candidateSessionIds)];
    const matching: TaskExecutionChild[] = [];
    for (const ids of chunks(candidateIds, SQLITE_BINDING_BATCH_SIZE)) {
      const rows = db
        .all<SessionStorageRow>(
          sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
            WHERE columnar_version = 3 AND session_id IN ${sql.in(ids)}`,
        )
        .map(decodeSessionRow);
      for (const session of rows) {
        if (!isTaskSession(session) || !session.parentSessionId) continue;
        matching.push({ sessionId: session.sessionId, parentSessionId: session.parentSessionId });
      }
    }
    return matching;
  };

  const taskChildIdsForCandidatesInTransaction = (
    db: AppDb,
    input: {
      readonly parentSessionId: string;
      readonly candidateSessionIds: readonly string[];
    },
  ): readonly string[] => {
    return taskChildrenForCandidatesInTransaction(db, input.candidateSessionIds)
      .filter((child) => child.parentSessionId === input.parentSessionId)
      .map((child) => child.sessionId);
  };

  return {
    taskParentIdInTransaction,
    taskChildrenForCandidatesInTransaction,
    taskChildrenForCandidates: async (candidateSessionIds) =>
      taskChildrenForCandidatesInTransaction(options.db, candidateSessionIds),
    taskChildIdsForCandidatesInTransaction,
    taskSiblingIdsForCandidates: async (sessionId, candidateSessionIds) => {
      const parentSessionId = taskParentIdInTransaction(options.db, sessionId);
      if (!parentSessionId) return [];
      return taskChildIdsForCandidatesInTransaction(options.db, {
        parentSessionId,
        candidateSessionIds,
      }).filter((candidateSessionId) => candidateSessionId !== sessionId);
    },
  };
}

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

const SQLITE_BINDING_BATCH_SIZE = 500;

function* chunks<T>(values: readonly T[], size: number): Iterable<readonly T[]> {
  for (let start = 0; start < values.length; start += size) {
    yield values.slice(start, start + size);
  }
}
