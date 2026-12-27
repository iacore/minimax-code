import { writeHistoryCheckpointInTransaction } from '../legacy-migration/repo/history-checkpoint.js';
import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import type { DisplayMessageRecord, MessageRepository } from '../messages/repo/contract.js';
import type {
  QueueDispatchItem,
  QueueEnqueueInput,
  QueueRepository,
} from '../queue/repo/contract.js';
import { QueueClaimNotFoundError } from '../queue/repo/contract.js';
import type { QueueServiceOptions } from '../queue/service.js';
import type { SessionRecord } from './repo/contract.js';
import type { TurnSessionAdmission } from './lifecycle/deletion-gate.js';
import {
  decodeSessionRow,
  encodeSessionRow,
  type SessionStorageRow,
} from './repo/drizzle/codec.js';
import { writeSessionSearchDocument } from './repo/search.js';
import { normalizePageLimit } from './repo/pagination.js';
import { CURRENT_SESSION_DATA_VERSION } from './support/version.js';

export class SideChatError extends Error {
  constructor(
    readonly code:
      | 'SESSION_DELETING'
      | 'QUEUE_ITEM_NOT_TRANSFERABLE'
      | 'SIDECHAT_PREPARATION_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'SideChatError';
  }
}

export interface SideChatCommitInput {
  readonly mainSessionId: string;
  readonly sessionId: string;
  readonly title: string;
  readonly createdAtMs: number;
  readonly historyRelativeDir: string;
  readonly historyRevision: string;
  readonly targetRevision: string;
  readonly messageCount: number;
  readonly sourceMessageId?: string;
  readonly display: readonly DisplayMessageRecord[];
  readonly input?: Omit<QueueEnqueueInput, 'session'>;
  readonly model?: QueueEnqueueInput['model'];
  /** The side chat's own advisor; absent inherits the main conversation's. */
  readonly advisor?: SessionRecord['advisor'];
  readonly sourceClaim?: QueueDispatchItem;
}

/** Commits Side context, relation and an optional first execution input atomically. */
export function createSideChatDataCapability(options: {
  readonly db: AppDb;
  readonly queue: QueueRepository;
  readonly messages: MessageRepository;
  readonly deletion: TurnSessionAdmission;
  readonly resolveModel?: QueueServiceOptions['resolveModel'];
}) {
  function requireMain(db: AppDb, sessionId: string) {
    const row = db.get<SessionStorageRow>(
      sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions WHERE session_id = ${sessionId}`,
    );
    if (!row) throw new Error(`Session not found: ${sessionId}`);
    if (options.deletion.rejectionInTransaction(db, { sessionId }) === 'session-deleting') {
      throw new SideChatError('SESSION_DELETING', 'Session is being deleted');
    }
    return row;
  }

  return {
    async prepareModel(mainSessionId: string, model?: QueueEnqueueInput['model']) {
      const source = decodeSessionRow(requireMain(options.db, mainSessionId));
      return options.resolveModel ? options.resolveModel(source, model) : model;
    },
    activeSessionIds(mainSessionId: string): string[] {
      return options.db
        .all<{ id: string }>(
          sql`SELECT side_session_id AS id FROM local_runtime_session_sidechats
            WHERE main_session_id = ${mainSessionId}`,
        )
        .map(({ id }) => id);
    },
    relation(sessionId: string) {
      return options.db.get<{
        sideSessionId: string;
        mainSessionId: string;
        createdAtMs: number;
      }>(
        sql`SELECT side_session_id AS sideSessionId, main_session_id AS mainSessionId,
            created_at_ms AS createdAtMs
          FROM local_runtime_session_sidechats WHERE side_session_id = ${sessionId}`,
      );
    },
    list(mainSessionId: string, page: { limit?: number; cursor?: string } = {}) {
      const limit = normalizePageLimit(page.limit);
      const cursorRow = decodeCursor(page.cursor, mainSessionId);
      const conditions: SqlFragment[] = [
        sql`local_runtime_session_sidechats.main_session_id = ${mainSessionId}`,
      ];
      if (cursorRow) {
        conditions.push(
          sql`(local_runtime_session_sidechats.created_at_ms < ${cursorRow.createdAtMs}
            OR (local_runtime_session_sidechats.created_at_ms = ${cursorRow.createdAtMs}
              AND local_runtime_session_sidechats.side_session_id > ${cursorRow.sideSessionId}))`,
        );
      }
      const rows = options.db.all<SessionStorageRow>(
        sql`SELECT ${SESSION_COLUMNS}
          FROM local_runtime_session_sidechats
          INNER JOIN local_runtime_sessions
            ON local_runtime_sessions.session_id = local_runtime_session_sidechats.side_session_id
          WHERE ${sql.and(conditions)}
          ORDER BY local_runtime_session_sidechats.created_at_ms DESC,
            local_runtime_session_sidechats.side_session_id ASC
          LIMIT ${limit + 1}`,
      );
      const selected = rows.slice(0, limit).map(decodeSessionRow);
      const hasMore = rows.length > limit;
      return {
        sessions: selected,
        hasMore,
        ...(hasMore
          ? {
              nextCursor: Buffer.from(
                JSON.stringify({
                  mainSessionId,
                  createdAtMs: selected.at(-1)!.createdAtMs,
                  sideSessionId: selected.at(-1)!.sessionId,
                }),
              ).toString('base64url'),
            }
          : {}),
      };
    },
    promote(sessionId: string, nowMs: number) {
      return options.db.transaction(
        (db) => {
          const row = requireMain(db, sessionId);
          const session = decodeSessionRow(row);
          const relation = db.get<{
            sideSessionId: string;
            mainSessionId: string;
            createdAtMs: number;
          }>(
            sql`SELECT side_session_id AS sideSessionId, main_session_id AS mainSessionId,
                created_at_ms AS createdAtMs
              FROM local_runtime_session_sidechats WHERE side_session_id = ${sessionId}`,
          );
          if (!relation) {
            if (!session.sideChatOrigin) throw new Error('Session is not a SideChat');
            return { session };
          }
          requireMain(db, relation.mainSessionId);
          const promoted: SessionRecord = { ...session, visibility: 'visible', updatedAtMs: nowMs };
          db.run(
            sql`DELETE FROM local_runtime_session_sidechats WHERE side_session_id = ${sessionId}`,
          );
          const encoded = encodeSessionRow(promoted, {
            projectId: row.projectId,
            preservedRecordJson: row.recordJson,
          });
          db.run(sql`UPDATE local_runtime_sessions SET
            record_json = ${encoded.recordJson},
            updated_at_ms = ${encoded.updatedAtMs},
            columnar_version = ${encoded.columnarVersion},
            agent_name = ${encoded.agentName},
            runtime = ${encoded.runtime},
            session_type = ${encoded.sessionType},
            status = ${encoded.status},
            archived = ${encoded.archived},
            visibility = ${encoded.visibility},
            session_kind = ${encoded.sessionKind},
            purpose = ${encoded.purpose},
            purpose_kind = ${encoded.purposeKind},
            origin_cron_id = ${encoded.originCronId},
            parent_session_id = ${encoded.parentSessionId},
            workspace_dir = ${encoded.workspaceDir},
            project_workspace_dir = ${encoded.projectWorkspaceDir},
            is_default_workspace = ${encoded.isDefaultWorkspace},
            title = ${encoded.title},
            created_at_ms = ${encoded.createdAtMs},
            error_message = ${encoded.errorMessage},
            error_code = ${encoded.errorCode},
            extra_data_json = ${encoded.extraDataJson},
            project_id = ${encoded.projectId},
            history_relative_dir = ${encoded.historyRelativeDir}
            WHERE session_id = ${sessionId}`);
          writeSessionSearchDocument(db, promoted);
          return { session: promoted, previousMainSessionId: relation.mainSessionId };
        },
        { behavior: 'immediate' },
      );
    },
    commit(input: SideChatCommitInput) {
      const model = input.model ?? input.input?.model;
      return options.db.transaction(
        (db) => {
          const sourceRow = requireMain(db, input.mainSessionId);
          const source = decodeSessionRow(sourceRow);
          let consumed;
          if (input.sourceClaim) {
            if (input.sourceClaim.sessionId !== input.mainSessionId)
              throw new SideChatError(
                'QUEUE_ITEM_NOT_TRANSFERABLE',
                'Queue item does not belong to Main',
              );
            try {
              consumed = options.queue.consumeTransferClaimInTransaction(db, input.sourceClaim);
            } catch (error) {
              if (error instanceof QueueClaimNotFoundError)
                throw new SideChatError(
                  'QUEUE_ITEM_NOT_TRANSFERABLE',
                  'Queue item is no longer transferable',
                );
              throw error;
            }
          }
          const session: SessionRecord = {
            sessionId: input.sessionId,
            agentName: source.agentName,
            workspaceDir: source.workspaceDir,
            runtime: source.runtime,
            sessionType: 'branch',
            sessionKind: 'conversation',
            title: input.title,
            titleSource: 'default',
            parentSessionId: null,
            visibility: 'hidden',
            archived: false,
            status: 'idle',
            isDefaultWorkspace: source.isDefaultWorkspace,
            runLocation: source.runLocation,
            ...inheritedSettings(source, input.advisor),
            ...initialModelSnapshot(source, model),
            sessionOrigin: 'local-runtime',
            sessionDataVersion: CURRENT_SESSION_DATA_VERSION,
            origin: 'user',
            historyRelativeDir: input.historyRelativeDir,
            createdAtMs: input.createdAtMs,
            updatedAtMs: input.createdAtMs,
            sideChatOrigin: {
              mainSessionId: input.mainSessionId,
              capturedAtMs: input.createdAtMs,
              historyRevision: input.historyRevision,
              ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
              ...(input.display.at(-1)?.msg_id
                ? { inheritedThroughMessageId: input.display.at(-1)!.msg_id }
                : {}),
            },
          };
          const encoded = encodeSessionRow(session, { projectId: sourceRow.projectId });
          db.run(sql`INSERT INTO local_runtime_sessions (
            session_id, record_json, updated_at_ms, columnar_version, agent_name, runtime,
            session_type, status, archived, visibility, session_kind, purpose, purpose_kind,
            origin_cron_id, parent_session_id, workspace_dir, project_workspace_dir,
            is_default_workspace, title, created_at_ms, error_message, error_code,
            extra_data_json, project_id, history_relative_dir
          ) VALUES (
            ${encoded.sessionId}, ${encoded.recordJson}, ${encoded.updatedAtMs},
            ${encoded.columnarVersion}, ${encoded.agentName}, ${encoded.runtime},
            ${encoded.sessionType}, ${encoded.status}, ${encoded.archived}, ${encoded.visibility},
            ${encoded.sessionKind}, ${encoded.purpose}, ${encoded.purposeKind},
            ${encoded.originCronId}, ${encoded.parentSessionId}, ${encoded.workspaceDir},
            ${encoded.projectWorkspaceDir}, ${encoded.isDefaultWorkspace}, ${encoded.title},
            ${encoded.createdAtMs}, ${encoded.errorMessage}, ${encoded.errorCode},
            ${encoded.extraDataJson}, ${encoded.projectId}, ${encoded.historyRelativeDir}
          )`);
          writeSessionSearchDocument(db, session);
          writeHistoryCheckpointInTransaction(db, {
            sessionId: session.sessionId,
            migratedAtMs: input.createdAtMs,
            source: 'empty',
            messageCount: input.messageCount,
            targetRevision: input.targetRevision,
          });
          db.run(
            sql`INSERT INTO local_runtime_session_sidechats
              (side_session_id, main_session_id, created_at_ms)
              VALUES (${session.sessionId}, ${input.mainSessionId}, ${input.createdAtMs})`,
          );
          options.messages.upsertManyInTransaction(
            db,
            input.display.map((message) => ({ sessionId: session.sessionId, message })),
          );
          const queued = input.input
            ? options.queue.enqueueInTransaction(db, { ...input.input, session })
            : undefined;
          if (queued && !queued.value)
            throw new SideChatError('SIDECHAT_PREPARATION_FAILED', 'First input was not admitted');
          return { session, queued, consumed };
        },
        { behavior: 'immediate' },
      );
    },
  };
}

/**
 * A Side copies the main conversation's history, so it keeps the settings that history was built
 * under, and Main's advisor unless the side chat brings its own. An absent tool call mode stays
 * absent, which reads as native; an absent memory policy reads as the default.
 */
function inheritedSettings(
  source: SessionRecord,
  advisor: SessionRecord['advisor'],
): Pick<SessionRecord, 'appMode' | 'toolCallMode' | 'memoryPolicy' | 'advisor'> {
  return {
    appMode: source.appMode,
    toolCallMode: source.toolCallMode,
    memoryPolicy: source.memoryPolicy,
    advisor: advisor ?? source.advisor,
  };
}

function initialModelSnapshot(source: SessionRecord, model: QueueEnqueueInput['model']) {
  // 首发已解析的完整模型组与入队输入一致，不能混入父会话的 effort/context/output cap。
  if (model?.provider_id && model.model_id) {
    let variant = model.variant;
    if (model.reasoning !== undefined) variant = model.reasoning ? 'thinking' : '';
    return {
      effectiveModel: `${model.provider_id}/${model.model_id}`,
      effectiveModelVariant: variant,
      effectiveModelThinking: model.reasoning === false ? undefined : model.thinking,
      effectiveModelContextWindow: model.context_limit,
      effectiveModelMaxOutputTokens: model.max_output_tokens,
    };
  }
  // 没有显式模型组的队列转发维持既有父会话继承语义。
  return {
    effectiveModel: source.effectiveModel,
    effectiveModelVariant: source.effectiveModelVariant,
    effectiveModelThinking: source.effectiveModelThinking,
    effectiveModelContextWindow: source.effectiveModelContextWindow,
    effectiveModelMaxOutputTokens: source.effectiveModelMaxOutputTokens,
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

function decodeCursor(
  value: string | undefined,
  mainSessionId: string,
): { createdAtMs: number; sideSessionId: string } | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    return parsed?.mainSessionId === mainSessionId &&
      Number.isSafeInteger(parsed.createdAtMs) &&
      typeof parsed.sideSessionId === 'string'
      ? { createdAtMs: parsed.createdAtMs as number, sideSessionId: parsed.sideSessionId }
      : undefined;
  } catch {
    return undefined;
  }
}
