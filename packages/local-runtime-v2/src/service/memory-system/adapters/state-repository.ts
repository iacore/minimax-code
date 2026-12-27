import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';
import { MEMORY_SUMMARY_FILE } from '../contracts/storage-contracts.js';
import type {
  ApplyContentEditInput,
  BaselineFile,
  UpdateBaselineSummaryInput,
  CaptureAttemptRow,
  CaptureCommitInput,
  ConsolidationCommitInput,
  DeleteSessionInput,
  ExcludeSessionInput,
  ExpiredSessionCandidate,
  ListExpiredSessionCandidatesInput,
  MemoryCommitResult,
  MemoryScopeRow,
  MemoryStateRepository,
  PruneExpiredInput,
  PruneExpiredRow,
  ReconciliationWork,
  RecordCaptureFailureInput,
  RecordUsageInput,
  RecordUsageRow,
  ResetScopeInput,
  ResetScopeRow,
  ScopeKey,
  SelectionInput,
  SessionStateRow,
} from '../contracts.js';

const scopeColumns = sql`scope_key AS scopeKey, reset_epoch AS resetEpoch, reset_at_ms AS resetAtMs,
  consolidated_digest AS consolidatedDigest, last_consolidated_at_ms AS lastConsolidatedAtMs,
  created_at_ms AS createdAtMs, updated_at_ms AS updatedAtMs,
  governance_revision AS governanceRevision,
  consolidated_governance_revision AS consolidatedGovernanceRevision`;

const sessionColumns = sql`scope_key AS scopeKey, session_id AS sessionId,
  session_created_at_ms AS sessionCreatedAtMs, source_revision AS sourceRevision,
  source_digest AS sourceDigest, capture_contract_id AS captureContractId,
  output_digest AS outputDigest, content AS content, forget_rules AS forgetRules,
  agent_name AS agentName, project_name AS projectName, workspace_dir AS workspaceDir,
  captured_at_ms AS capturedAtMs, last_used_at_ms AS lastUsedAtMs,
  exclusion_reason AS exclusionReason, created_at_ms AS createdAtMs,
  updated_at_ms AS updatedAtMs`;

const captureAttemptColumns = sql`scope_key AS scopeKey, session_id AS sessionId,
  source_revision AS sourceRevision, attempts AS attempts, last_reason AS lastReason,
  retry_at_ms AS retryAtMs, updated_at_ms AS updatedAtMs`;

export class MemoryStateRepositoryImpl implements MemoryStateRepository {
  constructor(
    private readonly db: AppDb,
    private readonly nowMs: () => number = Date.now,
  ) {}

  async ensureScope(scopeKey: ScopeKey): Promise<MemoryScopeRow> {
    const now = this.nowMs();
    this.db.run(
      sql`INSERT INTO local_runtime_v2_memory_scopes
        (scope_key, reset_epoch, reset_at_ms, created_at_ms, updated_at_ms)
        VALUES (${scopeKey}, 0, 0, ${now}, ${now})
        ON CONFLICT DO NOTHING`,
    );
    return requireScope(this.db, scopeKey);
  }

  async markGovernanceChange(scopeKey: ScopeKey): Promise<void> {
    markGovernanceChange(this.db, scopeKey);
  }

  async getScope(scopeKey: ScopeKey): Promise<MemoryScopeRow | undefined> {
    const row = this.db.get<ScopeRaw>(
      sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes WHERE scope_key = ${scopeKey}`,
    );
    return row ? decodeScopeRow(row) : undefined;
  }

  async hasSessionStates(scopeKey: ScopeKey): Promise<boolean> {
    const row = this.db.get<{ sessionId: string }>(
      sql`SELECT session_id AS sessionId FROM local_runtime_v2_memory_session_states
        WHERE scope_key = ${scopeKey} LIMIT 1`,
    );
    return row !== undefined;
  }

  async getSessionState(
    scopeKey: ScopeKey,
    sessionId: string,
  ): Promise<SessionStateRow | undefined> {
    const row = this.db.get<SessionStateRaw>(
      sql`SELECT ${sessionColumns} FROM local_runtime_v2_memory_session_states
        WHERE scope_key = ${scopeKey} AND session_id = ${sessionId}`,
    );
    return row ? decodeSessionStateRow(row) : undefined;
  }

  async commitCapture(input: CaptureCommitInput): Promise<MemoryCommitResult> {
    return this.db.transaction(
      (tx) => {
        const scope = tx.get<ScopeRaw>(
          sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes WHERE scope_key = ${input.scopeKey}`,
        );
        const current = tx.get<SessionStateRaw>(
          sql`SELECT ${sessionColumns} FROM local_runtime_v2_memory_session_states
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );
        if (captureCommitConflict(scope, current, input)) return 'stale-input';

        const now = this.nowMs();
        const payload = captureStatePayload(input);
        if (current) {
          tx.run(
            sql`UPDATE local_runtime_v2_memory_session_states SET
              session_created_at_ms = ${payload.sessionCreatedAtMs},
              source_revision = ${payload.sourceRevision},
              source_digest = ${payload.sourceDigest},
              capture_contract_id = ${payload.captureContractId},
              output_digest = ${payload.outputDigest},
              content = ${payload.content},
              agent_name = ${payload.agentName},
              project_name = ${payload.projectName},
              workspace_dir = ${payload.workspaceDir},
              captured_at_ms = ${payload.capturedAtMs},
              updated_at_ms = ${now}
              WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
          );
        } else {
          tx.run(
            sql`INSERT INTO local_runtime_v2_memory_session_states
              (scope_key, session_id, session_created_at_ms, source_revision, source_digest,
               capture_contract_id, output_digest, content, agent_name, project_name, workspace_dir,
               captured_at_ms, created_at_ms, updated_at_ms)
              VALUES (${input.scopeKey}, ${input.sessionId}, ${payload.sessionCreatedAtMs},
                ${payload.sourceRevision}, ${payload.sourceDigest}, ${payload.captureContractId},
                ${payload.outputDigest}, ${payload.content}, ${payload.agentName},
                ${payload.projectName}, ${payload.workspaceDir}, ${payload.capturedAtMs},
                ${now}, ${now})`,
          );
        }

        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_capture_attempts
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );

        return 'committed' as MemoryCommitResult;
      },
      { behavior: 'immediate' },
    );
  }

  async createAdHocNote(
    input: CaptureCommitInput,
  ): Promise<'committed' | 'unchanged' | 'conflicting-call' | 'stale-epoch'> {
    return this.db.transaction(
      (tx) => {
        const scope = tx.get<ScopeRaw>(
          sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes WHERE scope_key = ${input.scopeKey}`,
        );
        if (!scope || scope.resetEpoch !== input.expectedResetEpoch) return 'stale-epoch';
        const current = tx.get<SessionStateRaw>(
          sql`SELECT ${sessionColumns} FROM local_runtime_v2_memory_session_states
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );
        if (current)
          return current.sourceDigest === input.sourceDigest &&
            current.exclusionReason === null &&
            current.content !== null
            ? 'unchanged'
            : 'conflicting-call';
        const now = this.nowMs();
        const payload = captureStatePayload(input);
        tx.run(
          sql`INSERT INTO local_runtime_v2_memory_session_states
            (scope_key, session_id, session_created_at_ms, source_revision, source_digest,
             capture_contract_id, output_digest, content, agent_name, project_name, workspace_dir,
             captured_at_ms, created_at_ms, updated_at_ms)
            VALUES (${input.scopeKey}, ${input.sessionId}, ${payload.sessionCreatedAtMs},
              ${payload.sourceRevision}, ${payload.sourceDigest}, ${payload.captureContractId},
              ${payload.outputDigest}, ${payload.content}, ${payload.agentName},
              ${payload.projectName}, ${payload.workspaceDir}, ${payload.capturedAtMs},
              ${now}, ${now})`,
        );
        // 显式记忆请求不走治理版本：绕过成功冷却会让每条 note 都立刻触发一轮整理(§5.6)。
        return 'committed';
      },
      { behavior: 'immediate' },
    );
  }

  async listAdHocNotes(scopeKey: ScopeKey): Promise<readonly SessionStateRow[]> {
    const scope = await this.getScope(scopeKey);
    if (!scope) return [];
    return this.db
      .all<SessionStateRaw>(
        sql`SELECT ${sessionColumns} FROM local_runtime_v2_memory_session_states
          WHERE scope_key = ${scopeKey}
            AND session_id LIKE 'note-%'
            AND session_created_at_ms > ${scope.resetAtMs}
            AND exclusion_reason IS NULL
            AND content IS NOT NULL
            AND content <> ''
          ORDER BY captured_at_ms ASC, session_id ASC`,
      )
      .map(decodeSessionStateRow);
  }

  async recordCaptureFailure(input: RecordCaptureFailureInput): Promise<void> {
    this.db.transaction(
      (tx) => {
        const current = tx.get<CaptureAttemptRaw>(
          sql`SELECT ${captureAttemptColumns} FROM local_runtime_v2_memory_capture_attempts
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );

        const attempts =
          current && current.sourceRevision === input.sourceRevision ? current.attempts + 1 : 1;

        tx.run(
          sql`INSERT INTO local_runtime_v2_memory_capture_attempts
            (scope_key, session_id, source_revision, attempts, last_reason, retry_at_ms, updated_at_ms)
            VALUES (${input.scopeKey}, ${input.sessionId}, ${input.sourceRevision},
              ${attempts}, ${input.reason}, ${input.retryAtMs}, ${input.nowMs})
            ON CONFLICT (scope_key, session_id) DO UPDATE SET
              source_revision = excluded.source_revision,
              attempts = excluded.attempts,
              last_reason = excluded.last_reason,
              retry_at_ms = excluded.retry_at_ms,
              updated_at_ms = excluded.updated_at_ms`,
        );
      },
      { behavior: 'immediate' },
    );
  }

  async listCaptureAttempts(scopeKey: ScopeKey): Promise<readonly CaptureAttemptRow[]> {
    return this.db
      .all<CaptureAttemptRaw>(
        sql`SELECT ${captureAttemptColumns} FROM local_runtime_v2_memory_capture_attempts
          WHERE scope_key = ${scopeKey}`,
      )
      .map(decodeCaptureAttemptRow);
  }

  async selectCurrentSessions(input: SelectionInput): Promise<readonly SessionStateRow[]> {
    const rows = this.db.all<SessionStateRaw>(
      sql`SELECT ${sessionColumns} FROM local_runtime_v2_memory_session_states
        WHERE scope_key = ${input.scopeKey}
          AND exclusion_reason IS NULL
          AND session_created_at_ms > ${input.createdAfterMs}
          AND session_id NOT LIKE 'note-%'
          AND content <> ''
          AND content IS NOT NULL
        ORDER BY coalesce(last_used_at_ms, captured_at_ms) DESC,
          captured_at_ms DESC, session_id ASC
        LIMIT ${input.maxSessions}`,
    );
    return rows.map(decodeSessionStateRow);
  }

  async commitConsolidation(input: ConsolidationCommitInput): Promise<MemoryCommitResult> {
    return this.db.transaction(
      (tx) => {
        const scope = tx.get<ScopeRaw>(
          sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes WHERE scope_key = ${input.scopeKey}`,
        );
        if (!scope || scope.resetEpoch !== input.expectedResetEpoch) return 'stale-input';
        // 续跑发布的输入冻结在保存草稿时，只要求期间没有治理变更；否则核对选集仍是当前状态。
        const current =
          input.frozenGovernanceRevision !== undefined
            ? scope.governanceRevision === input.frozenGovernanceRevision
            : selectionIsCurrent(tx, input, scope.resetAtMs);
        if (!current) return 'stale-input';

        const now = this.nowMs();
        tx.run(
          sql`UPDATE local_runtime_v2_memory_scopes SET
            consolidated_digest = ${input.inputDigest},
            consolidated_governance_revision = ${scope.governanceRevision},
            last_consolidated_at_ms = ${input.consolidatedAtMs},
            updated_at_ms = ${now}
            WHERE scope_key = ${input.scopeKey} AND reset_epoch = ${input.expectedResetEpoch}`,
        );

        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_baseline_files WHERE scope_key = ${input.scopeKey}`,
        );
        for (const file of input.baselineFiles) {
          tx.run(
            sql`INSERT INTO local_runtime_v2_memory_baseline_files
              (scope_key, file_name, content, updated_at_ms)
              VALUES (${input.scopeKey}, ${file.fileName}, ${file.content}, ${input.consolidatedAtMs})`,
          );
        }

        return 'committed' as MemoryCommitResult;
      },
      { behavior: 'immediate' },
    );
  }

  async listBaselineFiles(scopeKey: ScopeKey): Promise<readonly BaselineFile[]> {
    return this.db.all<BaselineFile>(
      sql`SELECT file_name AS fileName, content AS content
        FROM local_runtime_v2_memory_baseline_files
        WHERE scope_key = ${scopeKey}
        ORDER BY file_name ASC`,
    );
  }

  async updateBaselineSummary(input: UpdateBaselineSummaryInput): Promise<MemoryCommitResult> {
    return this.db.transaction(
      (tx) => {
        const current = tx.get<{ content: string }>(
          sql`SELECT content AS content FROM local_runtime_v2_memory_baseline_files
            WHERE scope_key = ${input.scopeKey} AND file_name = ${MEMORY_SUMMARY_FILE}`,
        );
        if (!current || current.content !== input.expectedContent) return 'stale-input';
        tx.run(
          sql`UPDATE local_runtime_v2_memory_baseline_files
            SET content = ${input.content}, updated_at_ms = ${input.updatedAtMs}
            WHERE scope_key = ${input.scopeKey} AND file_name = ${MEMORY_SUMMARY_FILE}`,
        );
        return 'committed';
      },
      { behavior: 'immediate' },
    );
  }

  async applyContentEdit(input: ApplyContentEditInput): Promise<MemoryCommitResult> {
    return this.db.transaction(
      (tx) => {
        const scope = tx.get<ScopeRaw>(
          sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes WHERE scope_key = ${input.scopeKey}`,
        );
        if (!scope || scope.resetEpoch !== input.expectedResetEpoch) return 'stale-input';

        const state = tx.get<SessionStateRaw>(
          sql`SELECT ${sessionColumns} FROM local_runtime_v2_memory_session_states
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );
        if (!state || state.outputDigest !== input.expectedOutputDigest) return 'stale-input';

        const forgetRules = mergeForgetRules(state.forgetRules, input.appendForgetRule);

        tx.run(
          sql`UPDATE local_runtime_v2_memory_session_states SET
            content = ${input.newContent ?? null},
            output_digest = ${input.newOutputDigest},
            forget_rules = ${forgetRules},
            exclusion_reason = ${
              input.exclusionReason === undefined ? state.exclusionReason : input.exclusionReason
            },
            updated_at_ms = ${input.updatedAtMs}
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );

        markGovernanceChange(tx, input.scopeKey);
        return 'committed' as MemoryCommitResult;
      },
      { behavior: 'immediate' },
    );
  }

  async resetScope(input: ResetScopeInput): Promise<ResetScopeRow> {
    return this.db.transaction(
      (tx) => {
        const scope = requireScope(tx, input.scopeKey);
        const newEpoch = scope.resetEpoch + 1;
        const newResetAtMs = Math.max(scope.resetAtMs, input.requestedAtMs);
        const now = this.nowMs();

        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_session_states WHERE scope_key = ${input.scopeKey}`,
        );
        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_capture_attempts WHERE scope_key = ${input.scopeKey}`,
        );
        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_baseline_files WHERE scope_key = ${input.scopeKey}`,
        );

        tx.run(
          sql`UPDATE local_runtime_v2_memory_scopes SET
            reset_epoch = ${newEpoch},
            reset_at_ms = ${newResetAtMs},
            consolidated_digest = NULL,
            last_consolidated_at_ms = NULL,
            updated_at_ms = ${now}
            WHERE scope_key = ${input.scopeKey}`,
        );

        return {
          scopeKey: input.scopeKey,
          resetEpoch: newEpoch,
          resetAtMs: newResetAtMs,
        };
      },
      { behavior: 'immediate' },
    );
  }

  async excludeSession(input: ExcludeSessionInput): Promise<MemoryCommitResult> {
    return this.db.transaction(
      (tx) => {
        const scope = tx.get<ScopeRaw>(
          sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes WHERE scope_key = ${input.scopeKey}`,
        );
        if (!scope) return 'stale-input';

        const current = tx.get<SessionStateRaw>(
          sql`SELECT ${sessionColumns} FROM local_runtime_v2_memory_session_states
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );

        if (current) {
          if (current.sourceRevision !== (input.expectedSourceRevision ?? null))
            return 'stale-input';
          tx.run(
            sql`UPDATE local_runtime_v2_memory_session_states SET
              exclusion_reason = ${input.reason},
              content = NULL,
              updated_at_ms = ${input.updatedAtMs}
              WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
          );
        } else {
          if (input.expectedSourceRevision !== undefined) return 'stale-input';
          tx.run(
            sql`INSERT INTO local_runtime_v2_memory_session_states
              (scope_key, session_id, session_created_at_ms, source_revision, source_digest,
               capture_contract_id, output_digest, content, captured_at_ms, exclusion_reason,
               created_at_ms, updated_at_ms)
              VALUES (${input.scopeKey}, ${input.sessionId}, 0, '', '', '', '', NULL, 0,
                ${input.reason}, ${input.updatedAtMs}, ${input.updatedAtMs})`,
          );
        }

        markGovernanceChange(tx, input.scopeKey);
        return 'committed' as MemoryCommitResult;
      },
      { behavior: 'immediate' },
    );
  }

  async deleteSessionState(input: DeleteSessionInput): Promise<'updated' | 'unchanged'> {
    return this.db.transaction(
      (tx) => {
        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_capture_attempts
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );
        const result = tx.run(
          sql`DELETE FROM local_runtime_v2_memory_session_states
            WHERE scope_key = ${input.scopeKey} AND session_id = ${input.sessionId}`,
        );
        if (changes(result) > 0) markGovernanceChange(tx, input.scopeKey);
        return changes(result) > 0 ? ('updated' as const) : ('unchanged' as const);
      },
      { behavior: 'immediate' },
    );
  }

  async recordUsage(input: RecordUsageInput): Promise<RecordUsageRow> {
    const sessionIds = [...new Set(input.sourceSessionIds)].sort();
    if (sessionIds.length === 0) return { updated: 0, ignored: 0 };

    return this.db.transaction(
      (tx) => {
        let updated = 0;
        let ignored = 0;
        for (const sessionId of sessionIds) {
          const row = tx.get<{ sessionId: string }>(
            sql`SELECT session_id AS sessionId FROM local_runtime_v2_memory_session_states
              WHERE scope_key = ${input.scopeKey}
                AND session_id = ${sessionId}
                AND exclusion_reason IS NULL`,
          );
          if (!row) {
            ignored += 1;
            continue;
          }

          tx.run(
            sql`UPDATE local_runtime_v2_memory_session_states SET
              last_used_at_ms = CASE
                WHEN last_used_at_ms IS NULL OR last_used_at_ms < ${input.usedAtMs}
                THEN ${input.usedAtMs}
                ELSE last_used_at_ms
              END,
              updated_at_ms = ${this.nowMs()}
              WHERE scope_key = ${input.scopeKey} AND session_id = ${sessionId}`,
          );
          updated += 1;
        }
        return { updated, ignored };
      },
      { behavior: 'immediate' },
    );
  }

  async listExpiredSessionCandidates(
    input: ListExpiredSessionCandidatesInput,
  ): Promise<readonly ExpiredSessionCandidate[]> {
    const cutoff = input.nowMs - input.retentionDays * 86_400_000;
    return this.db
      .all<{ scopeKey: string; sessionId: string }>(
        sql`SELECT scope_key AS scopeKey, session_id AS sessionId
          FROM local_runtime_v2_memory_session_states
          WHERE exclusion_reason IS NULL
            AND (
              (last_used_at_ms IS NOT NULL AND last_used_at_ms < ${cutoff})
              OR (last_used_at_ms IS NULL AND captured_at_ms < ${cutoff})
            )
          ORDER BY scope_key ASC, session_id ASC
          LIMIT ${input.limit}`,
      )
      .map((r) => ({ scopeKey: r.scopeKey as ScopeKey, sessionId: r.sessionId }));
  }

  async pruneExpired(input: PruneExpiredInput): Promise<PruneExpiredRow> {
    if (input.sessionIds.length === 0) return { prunedSessionIds: [] };

    return this.db.transaction(
      (tx) => {
        const eligible = tx
          .all<{ sessionId: string }>(
            sql`SELECT session_id AS sessionId FROM local_runtime_v2_memory_session_states
              WHERE scope_key = ${input.scopeKey}
                AND ${sql.in('session_id', [...input.sessionIds])}
                AND exclusion_reason IS NULL
                AND (
                  (last_used_at_ms IS NOT NULL AND last_used_at_ms < ${input.cutoffAtMs})
                  OR (last_used_at_ms IS NULL AND captured_at_ms < ${input.cutoffAtMs})
                )`,
          )
          .map((r) => r.sessionId);

        if (eligible.length === 0) return { prunedSessionIds: [] };

        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_capture_attempts
            WHERE scope_key = ${input.scopeKey} AND ${sql.in('session_id', eligible)}`,
        );
        tx.run(
          sql`DELETE FROM local_runtime_v2_memory_session_states
            WHERE scope_key = ${input.scopeKey} AND ${sql.in('session_id', eligible)}`,
        );

        markGovernanceChange(tx, input.scopeKey);
        return { prunedSessionIds: eligible };
      },
      { behavior: 'immediate' },
    );
  }

  async listReconciliationWork(_nowMs: number): Promise<ReconciliationWork> {
    const allScopes = this.db.all<ScopeRaw>(
      sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes`,
    );

    const activeScopes = allScopes.map((s) => s.scopeKey as ScopeKey);
    const scopesNeedingConsolidation: ScopeKey[] = [];
    const scopesNeedingFileCleanup: ScopeKey[] = [];

    for (const scope of allScopes) {
      const hasEligibleSessions = this.db.get<{ n: number }>(
        sql`SELECT 1 AS n FROM local_runtime_v2_memory_session_states
          WHERE scope_key = ${scope.scopeKey}
            AND exclusion_reason IS NULL
            AND content IS NOT NULL
            AND session_created_at_ms > ${scope.resetAtMs}
          LIMIT 1`,
      );

      if (scopeNeedsConsolidation(this.db, scope, Boolean(hasEligibleSessions))) {
        scopesNeedingConsolidation.push(scope.scopeKey as ScopeKey);
      }

      if (scope.resetAtMs > 0 && scope.consolidatedDigest === null) {
        scopesNeedingFileCleanup.push(scope.scopeKey as ScopeKey);
      }
    }

    return {
      scopesNeedingConsolidation,
      scopesNeedingGovernance: allScopes
        .filter((s) => s.governanceRevision !== s.consolidatedGovernanceRevision)
        .map((s) => s.scopeKey as ScopeKey),
      activeScopes,
      scopesNeedingFileCleanup,
    };
  }
}

/** commitCapture 写入的行载荷；update 与 insert 共用，undefined 统一落 NULL。 */
function captureStatePayload(input: CaptureCommitInput) {
  return {
    sessionCreatedAtMs: input.sessionCreatedAtMs,
    sourceRevision: input.sourceRevision,
    sourceDigest: input.sourceDigest,
    captureContractId: input.captureContractId,
    outputDigest: input.outputDigest,
    content: input.content ?? null,
    agentName: input.agentName ?? null,
    projectName: input.projectName ?? null,
    workspaceDir: input.workspaceDir ?? null,
    capturedAtMs: input.capturedAtMs,
  };
}

/** commitCapture 的条件检查：任一不满足即 stale-input（§5.12），不区分冲突原因。 */
function captureCommitConflict(
  scope: { readonly resetEpoch: number; readonly resetAtMs: number } | undefined,
  current: { readonly exclusionReason: string | null; readonly sourceRevision: string } | undefined,
  input: CaptureCommitInput,
): boolean {
  if (!scope || scope.resetEpoch !== input.expectedResetEpoch) return true;
  if (input.sessionCreatedAtMs <= scope.resetAtMs) return true;
  if (current) {
    if (current.exclusionReason !== null) return true;
    return current.sourceRevision !== (input.expectedSourceRevision ?? null);
  }
  return input.expectedSourceRevision !== undefined;
}

/** 规则只追加不改写；无既有规则时新规则即全文（§5.8）。 */
function mergeForgetRules(existing: string | null, appended: string | undefined): string | null {
  if (appended === undefined) return existing;
  return existing === null ? appended : `${existing}\n${appended}`;
}

function scopeNeedsConsolidation(
  db: AppDb,
  scope: ScopeRaw,
  hasEligibleSessions: boolean,
): boolean {
  if (!hasEligibleSessions) return scope.consolidatedDigest !== null;
  if (scope.consolidatedDigest === null) return true;
  if (scope.lastConsolidatedAtMs === null) return false;

  // 同一毫秒内发布后新增的 note 仍需进入下一轮；基线成员关系独立于时钟。
  const newNote = db.get<{ n: number }>(
    sql`SELECT 1 AS n FROM local_runtime_v2_memory_session_states
      WHERE scope_key = ${scope.scopeKey}
        AND session_id LIKE 'note-%'
        AND session_created_at_ms > ${scope.resetAtMs}
        AND exclusion_reason IS NULL
        AND content IS NOT NULL
        AND content <> ''
        AND NOT EXISTS (
          SELECT 1 FROM local_runtime_v2_memory_baseline_files
          WHERE local_runtime_v2_memory_baseline_files.scope_key = local_runtime_v2_memory_session_states.scope_key
            AND local_runtime_v2_memory_baseline_files.file_name =
              'extensions/ad_hoc/notes/' || local_runtime_v2_memory_session_states.session_id || '.md'
        )
      LIMIT 1`,
  );
  if (newNote) return true;

  const newer = db.get<{ n: number }>(
    sql`SELECT 1 AS n FROM local_runtime_v2_memory_session_states
      WHERE scope_key = ${scope.scopeKey}
        AND updated_at_ms > ${scope.lastConsolidatedAtMs}
      LIMIT 1`,
  );
  return Boolean(newer);
}

function requireScope(db: AppDb, scopeKey: ScopeKey | string): MemoryScopeRow {
  const row = db.get<ScopeRaw>(
    sql`SELECT ${scopeColumns} FROM local_runtime_v2_memory_scopes WHERE scope_key = ${scopeKey}`,
  );
  if (!row) throw new Error(`Scope not found: ${scopeKey}`);
  return decodeScopeRow(row);
}

interface ScopeRaw {
  readonly scopeKey: string;
  readonly resetEpoch: number;
  readonly resetAtMs: number;
  readonly consolidatedDigest: string | null;
  readonly lastConsolidatedAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly governanceRevision: number;
  readonly consolidatedGovernanceRevision: number;
}
interface SessionStateRaw {
  readonly scopeKey: string;
  readonly sessionId: string;
  readonly sessionCreatedAtMs: number;
  readonly sourceRevision: string;
  readonly sourceDigest: string;
  readonly captureContractId: string;
  readonly outputDigest: string;
  readonly content: string | null;
  readonly forgetRules: string | null;
  readonly agentName: string | null;
  readonly projectName: string | null;
  readonly workspaceDir: string | null;
  readonly capturedAtMs: number;
  readonly lastUsedAtMs: number | null;
  readonly exclusionReason: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}
interface CaptureAttemptRaw {
  readonly scopeKey: string;
  readonly sessionId: string;
  readonly sourceRevision: string;
  readonly attempts: number;
  readonly lastReason: string | null;
  readonly retryAtMs: number;
  readonly updatedAtMs: number;
}

function decodeScopeRow(row: ScopeRaw): MemoryScopeRow {
  return {
    scopeKey: row.scopeKey as ScopeKey,
    resetEpoch: row.resetEpoch,
    governanceRevision: row.governanceRevision,
    consolidatedGovernanceRevision: row.consolidatedGovernanceRevision,
    resetAtMs: row.resetAtMs,
    consolidatedDigest: row.consolidatedDigest ?? undefined,
    lastConsolidatedAtMs: row.lastConsolidatedAtMs ?? undefined,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  };
}

function decodeSessionStateRow(row: SessionStateRaw): SessionStateRow {
  return {
    scopeKey: row.scopeKey as ScopeKey,
    sessionId: row.sessionId,
    sessionCreatedAtMs: row.sessionCreatedAtMs,
    sourceRevision: row.sourceRevision,
    sourceDigest: row.sourceDigest,
    captureContractId: row.captureContractId,
    outputDigest: row.outputDigest,
    content: row.content ?? undefined,
    forgetRules: row.forgetRules ?? undefined,
    agentName: row.agentName ?? undefined,
    projectName: row.projectName ?? undefined,
    workspaceDir: row.workspaceDir ?? undefined,
    capturedAtMs: row.capturedAtMs,
    lastUsedAtMs: row.lastUsedAtMs ?? undefined,
    exclusionReason: row.exclusionReason ?? undefined,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  };
}

function decodeCaptureAttemptRow(row: CaptureAttemptRaw): CaptureAttemptRow {
  return {
    scopeKey: row.scopeKey as ScopeKey,
    sessionId: row.sessionId,
    sourceRevision: row.sourceRevision,
    attempts: row.attempts,
    lastReason: row.lastReason ?? undefined,
    retryAtMs: row.retryAtMs,
    updatedAtMs: row.updatedAtMs,
  };
}

function changes(result: unknown): number {
  return (result as { changes: number }).changes;
}

/** 整理开始时的选集与 note 仍与当前状态一致：note 集合完全相同，每个来源的输出指纹未变。 */
function selectionIsCurrent(
  db: AppDb,
  input: Pick<ConsolidationCommitInput, 'scopeKey' | 'expectedSelection'>,
  resetAtMs: number,
): boolean {
  const notes = db.all<{ sessionId: string; outputDigest: string }>(
    sql`SELECT session_id AS sessionId, output_digest AS outputDigest
      FROM local_runtime_v2_memory_session_states
      WHERE scope_key = ${input.scopeKey}
        AND session_id LIKE 'note-%'
        AND session_created_at_ms > ${resetAtMs}
        AND exclusion_reason IS NULL
        AND content IS NOT NULL
        AND content <> ''`,
  );
  const expectedNotes = new Map(
    input.expectedSelection
      .filter((row) => row.sessionId.startsWith('note-'))
      .map((row) => [row.sessionId, row.outputDigest]),
  );
  if (
    notes.length !== expectedNotes.size ||
    notes.some((row) => expectedNotes.get(row.sessionId) !== row.outputDigest)
  )
    return false;

  return input.expectedSelection.every((expected) => {
    const row = db.get<{ outputDigest: string }>(
      sql`SELECT output_digest AS outputDigest FROM local_runtime_v2_memory_session_states
        WHERE scope_key = ${input.scopeKey} AND session_id = ${expected.sessionId}`,
    );
    return row !== undefined && row.outputDigest === expected.outputDigest;
  });
}

/** 治理版本与事实变更同事务推进，普通采集和使用记账保持原水位。 */
function markGovernanceChange(db: AppDb, scopeKey: ScopeKey): void {
  db.run(
    sql`UPDATE local_runtime_v2_memory_scopes SET governance_revision = governance_revision + 1
      WHERE scope_key = ${scopeKey}`,
  );
}
