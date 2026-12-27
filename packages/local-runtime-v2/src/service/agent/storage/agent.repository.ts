import { isAbsolute } from 'node:path';

import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';
import {
  createLegacyAgentSource,
  type LegacyAgentRow,
} from '../../../infra/legacy-db/agent-source.js';
import { decryptIdentityField, encryptIdentityField } from './identity-codec.js';
import { AgentFiles, type CanonicalCustomAgentFile } from './agent-files.js';
import { BuiltinAgentFiles } from './builtin-agent-files.js';
import {
  canonicalConfigForInsert,
  discardInitialCustomConfig,
  isConfigNotFound,
  mergeLegacyPrompt,
  runtimeStateUnavailable,
  type PublishedCustomConfig,
  unsupportedCustomLegacyAsset,
} from './agent-create-publication.js';
import { LegacyCustomAgentIdentityReceipt } from './legacy-migration/legacy-custom-identity-receipt.js';
import {
  canonicalCustomRuntimeFields,
  canonicalCustomTimestamps,
  runtimeIndexForUpdate,
  runtimeUpdateValues,
  type RuntimeIndexInput,
} from './runtime-index.js';
import { resolveFrozenLegacyHistoryNotice } from './legacy-migration/_migration-legacy-agents.js';
import { AgentServiceError } from '../errors.js';
import {
  AgentConfigError,
  type CanonicalAgentConfig,
  type CanonicalAgentMavisConfig,
} from './canonical-agent-config.js';
import { LEGACY_PRIMARY_AGENT_NAME, PRIMARY_AGENT_NAME, isReservedName } from '../domain/names.js';
import { isPrimaryFamilyName } from '../domain/primary-identity.js';
import {
  encodeAgentRoleForStorage,
  normalizeStoredAgentRole,
  roleObservationStatus,
} from '../domain/roles.js';
import type {
  AgentAvatarAsset,
  AgentCanonicalDocument,
  AgentStoreAssetsUpdate,
  AgentStoreConfig,
  LegacyCustomAgentIdentitySource,
  LegacyCustomAgentMaterializationResult,
  AgentStoreIdentity,
  AgentStoreInsert,
  AgentStoreMeta,
  AgentStorePort,
  AgentPromptMaterializationAction,
  AgentPromptPublicationOutcome,
  AgentStoreUpdate,
  AgentSystemFactCallbacks,
} from '../contracts.js';

export interface AgentRepositoryOptions {
  readonly db: AppDb;
  readonly dataDir: string;
  readonly facts?: Pick<AgentSystemFactCallbacks, 'onAgentRoleObservation'>;
}

type LegacyMaterializationInspection = {
  readonly plainSystemPrompt?: string | null;
  readonly canonicalError?: AgentConfigError;
  readonly alreadyCanonical: boolean;
  readonly canonical?: CanonicalAgentConfig;
};

type LegacyMaterializationInput = {
  readonly config: AgentStoreConfig | null;
  readonly persona: string | null;
  readonly systemPrompt: string | null;
  readonly identity: AgentStoreIdentity | null;
  readonly displayName?: string;
  readonly identitySource: LegacyCustomAgentIdentitySource;
  readonly rowProvenance: boolean;
};

// Agent names cannot contain a dot, so this cannot collide with a Custom
// Agent's existing per-directory lock key.
const DISPLAY_NAME_LOCK_KEY = '.display-name-roster';

interface AgentRow {
  readonly agentName: string;
  readonly agentRole: unknown;
  readonly frameworkType: string;
  readonly pid: number | null;
  readonly port: number | null;
  readonly processAlive: number | null;
  readonly lastActiveAt: number | null;
  readonly configSyncedHash: string | null;
  readonly opencodeConfigHash: string | null;
  readonly mainSessionId: string | null;
  readonly legacyHistorySessionId: string | null;
  readonly sourceProject: string | null;
  readonly harnessSourceType: string;
  readonly creationSource: string | null;
  readonly encDisplayName: string | null;
  readonly encDescription: string | null;
  readonly encAvatar: string | null;
  readonly greetingSent: number;
  readonly starTimestamp: number | null;
  readonly pinned: number | null;
  readonly pinnedAt: number | null;
  readonly spawnedByDataDir: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

const AGENT_SELECT = sql`
  agent_name AS agentName, agent_role AS agentRole, framework_type AS frameworkType,
  pid AS pid, port AS port, process_alive AS processAlive, last_active_at AS lastActiveAt,
  config_synced_hash AS configSyncedHash, opencode_config_hash AS opencodeConfigHash,
  main_session_id AS mainSessionId, legacy_history_session_id AS legacyHistorySessionId,
  source_project AS sourceProject, harness_source_type AS harnessSourceType,
  creation_source AS creationSource, enc_display_name AS encDisplayName,
  enc_description AS encDescription, enc_avatar AS encAvatar, greeting_sent AS greetingSent,
  star_timestamp AS starTimestamp, pinned AS pinned, pinned_at AS pinnedAt,
  spawned_by_data_dir AS spawnedByDataDir, created_at AS createdAt, updated_at AS updatedAt
`;

type PrimaryFamilyRow = Pick<AgentRow, 'agentName' | 'agentRole' | 'creationSource'>;

type PrimaryFamilyNormalizationValues = {
  creationSource?: string;
  agentRole?: unknown;
};

function primaryFamilyNormalizationValues(
  row: PrimaryFamilyRow,
): PrimaryFamilyNormalizationValues | undefined {
  const values: PrimaryFamilyNormalizationValues = {};
  if (!isTrustedBuiltin(normalizeCreationSource(row.creationSource))) {
    values.creationSource = 'builtin';
  }
  if (normalizeStoredAgentRole(row.agentRole) !== 'orchestrator') {
    values.agentRole = encodeAgentRoleForStorage('orchestrator');
  }
  return Object.keys(values).length > 0 ? values : undefined;
}

/** Agent owner persistence: shared AppDb plus the existing on-disk Agent layout. */
export class DrizzleAgentRepository implements AgentStorePort {
  private readonly files: AgentFiles;
  private readonly builtinFiles: BuiltinAgentFiles;
  private readonly identityReceipt: LegacyCustomAgentIdentityReceipt;
  private readonly observedRoles = new Set<string>();
  private legacySourceDisplayNames: Promise<ReadonlyMap<string, string>> | undefined;

  constructor(private readonly options: AgentRepositoryOptions) {
    this.files = new AgentFiles(options.dataDir);
    this.builtinFiles = new BuiltinAgentFiles(this.files, options.dataDir);
    this.identityReceipt = new LegacyCustomAgentIdentityReceipt(options.dataDir);
  }

  withDisplayNameLock<T>(operation: () => Promise<T>): Promise<T> {
    return this.files.withLock(DISPLAY_NAME_LOCK_KEY, operation);
  }

  withCreationLock<T>(name: string, operation: () => Promise<T>): Promise<T> {
    return this.files.withCreationLock(name, operation);
  }

  normalizePrimaryFamilyRows(): Promise<number> {
    const rows = this.options.db.all<PrimaryFamilyRow>(
      sql`
        SELECT agent_name AS agentName, agent_role AS agentRole,
               creation_source AS creationSource
        FROM agents
        WHERE agent_name IN (${PRIMARY_AGENT_NAME}, ${LEGACY_PRIMARY_AGENT_NAME})
      `,
    );
    if (!rows.some((row) => primaryFamilyNormalizationValues(row) !== undefined)) {
      return Promise.resolve(0);
    }
    return Promise.resolve(
      this.options.db.transaction(
        (tx) => {
          const currentRows = tx.all<PrimaryFamilyRow>(
            sql`
              SELECT agent_name AS agentName, agent_role AS agentRole,
                     creation_source AS creationSource
              FROM agents
              WHERE agent_name IN (${PRIMARY_AGENT_NAME}, ${LEGACY_PRIMARY_AGENT_NAME})
            `,
          );
          let normalized = 0;
          for (const row of currentRows) {
            const values = primaryFamilyNormalizationValues(row);
            if (!values) continue;
            const assignments = [
              ...(values.creationSource !== undefined
                ? [sql`creation_source = ${values.creationSource}`]
                : []),
              ...(values.agentRole !== undefined ? [sql`agent_role = ${values.agentRole}`] : []),
            ];
            normalized += this.changes(
              tx.run(
                sql`UPDATE agents SET ${sql.csv(assignments)} WHERE agent_name = ${row.agentName}`,
              ),
            );
          }
          return normalized;
        },
        { behavior: 'immediate' },
      ),
    );
  }

  async insert(input: AgentStoreInsert): Promise<void> {
    // A Custom Agent's configuration is published before the SQLite index is
    // visible.  SQLite remains a runtime index; it must not become a second
    // editable source for profile, prompt, workspace, or capability settings.
    if (isTrustedBuiltin(input.creationSource)) {
      this.insertIndexRow(input);
      return;
    }
    const publication = await this.publishCustomConfig(input);
    try {
      this.insertIndexRow(input);
    } catch {
      if (this.hasExistingCustomRuntimeState(input.name)) return;
      if (input.initialDefinition !== undefined) {
        await discardInitialCustomConfig({
          files: this.files,
          db: this.options.db,
          name: input.name,
          publication,
        });
      }
      // Legacy primitive creates retain their retryable canonical file. An
      // initial complete definition instead compensates all newly published
      // user-visible state before reporting failure.
      throw runtimeStateUnavailable();
    }
  }

  async get(name: string): Promise<AgentStoreMeta | undefined> {
    const row = this.options.db.get<AgentRow>(
      sql`SELECT ${AGENT_SELECT} FROM agents WHERE agent_name = ${name}`,
    );
    const builtin = Boolean(row && isTrustedBuiltin(normalizeCreationSource(row.creationSource)));
    if (builtin && row) return this.toMeta(row);
    const canonical = await this.readCanonicalCustomConfigIfPresent(name);
    if (canonical) {
      return this.toCanonicalCustomMeta(name, row ? this.toMeta(row) : undefined);
    }
    return undefined;
  }

  async list(
    options: { limit?: number; offset?: number; search?: string } = {},
  ): Promise<AgentStoreMeta[]> {
    const rows = this.options.db.all<AgentRow>(
      sql`SELECT ${AGENT_SELECT} FROM agents ORDER BY created_at DESC, agent_name ASC`,
    );
    const builtinRows = rows.filter((row) =>
      isTrustedBuiltin(normalizeCreationSource(row.creationSource)),
    );
    const builtinNames = new Set(builtinRows.map((row) => row.agentName));
    const customFiles = (await this.files.listCanonicalCustomAgents()).filter(
      (entry) => !builtinNames.has(entry.name),
    );
    const customNames = new Set(customFiles.map((entry) => entry.name));
    const rowsByName = new Map(rows.map((row) => [row.agentName, row]));
    const metas = [
      ...builtinRows
        .filter((row) => !customNames.has(row.agentName))
        .map((row) => this.toMeta(row)),
      ...customFiles.map((entry) => {
        const row = rowsByName.get(entry.name);
        return this.toCanonicalCustomMeta(
          entry.name,
          row && !isTrustedBuiltin(normalizeCreationSource(row.creationSource))
            ? this.toMeta(row)
            : undefined,
          entry,
        );
      }),
    ];
    const pattern = options.search?.trim().toLowerCase();
    const filtered = pattern
      ? metas.filter((meta) => meta.name.toLowerCase().includes(pattern))
      : metas;
    filtered.sort(
      (left, right) => right.createdAtMs - left.createdAtMs || left.name.localeCompare(right.name),
    );
    const start = options.offset === undefined ? 0 : Math.max(0, options.offset);
    const end = options.limit === undefined ? undefined : start + Math.max(0, options.limit);
    return filtered.slice(start, end);
  }

  async update(name: string, fields: AgentStoreUpdate): Promise<boolean> {
    const values = runtimeUpdateValues(fields);
    if (Object.keys(values).length === 0) return false;
    const assignments = [
      ...(values.agentRole !== undefined ? [sql`agent_role = ${values.agentRole}`] : []),
      ...(values.mainSessionId !== undefined
        ? [sql`main_session_id = ${values.mainSessionId}`]
        : []),
      ...(values.creationSource !== undefined
        ? [sql`creation_source = ${values.creationSource}`]
        : []),
      ...(values.greetingSent !== undefined
        ? [sql`greeting_sent = ${values.greetingSent}`]
        : []),
      ...(values.createdAt !== undefined ? [sql`created_at = ${values.createdAt}`] : []),
      ...(values.updatedAt !== undefined ? [sql`updated_at = ${values.updatedAt}`] : []),
    ];
    const changes = this.changes(
      this.options.db.run(sql`
        UPDATE agents
        SET ${sql.csv(assignments)}
        WHERE agent_name = ${name}
        ${
          fields.expectedMainSessionId === undefined
            ? sql.literal('')
            : sql`AND main_session_id = ${fields.expectedMainSessionId}`
        }
      `),
    );
    if (changes > 0) return true;
    if (fields.expectedMainSessionId !== undefined) return false;
    return this.reconcileCanonicalCustomRuntimeState(runtimeIndexForUpdate(name, fields));
  }

  async delete(name: string): Promise<boolean> {
    return this.files.withLock(name, async () => {
      await this.files.remove(name, true);
      return (
        this.changes(this.options.db.run(sql`DELETE FROM agents WHERE agent_name = ${name}`)) > 0
      );
    });
  }

  async getLegacyHistoryNotice(name: string): Promise<string | undefined> {
    const candidate = this.options.db.get<{ sessionId: string | null; createdAtMs: number }>(
      sql`SELECT legacy_history_session_id AS sessionId, created_at AS createdAtMs FROM agents WHERE agent_name = ${name}`,
    );
    const candidateSessionId = candidate?.sessionId;
    if (!candidate || !candidateSessionId) return undefined;
    const resolution = await resolveFrozenLegacyHistoryNotice({
      db: this.options.db,
      sourceDataDir: this.options.dataDir,
      candidate: {
        agentName: name,
        candidateSessionId,
        createdAtMs: candidate.createdAtMs,
      },
    });
    if (resolution.status === 'eligible') {
      const current = this.options.db.get<{ sessionId: string | null; createdAtMs: number }>(
        sql`SELECT legacy_history_session_id AS sessionId, created_at AS createdAtMs FROM agents WHERE agent_name = ${name}`,
      );
      if (
        !current ||
        current.sessionId !== candidateSessionId ||
        current.createdAtMs !== candidate.createdAtMs
      ) {
        return undefined;
      }
      return resolution.sessionId;
    }
    if (resolution.status === 'pending') {
      throw new AgentServiceError(
        'LEGACY_HISTORY_UNAVAILABLE',
        'Legacy history source is temporarily unavailable.',
      );
    }
    return undefined;
  }

  async deleteIfOwnerInstanceId(name: string, expectedOwnerInstanceId: string): Promise<boolean> {
    return this.files.withLock(name, async () => {
      if (!(await this.files.removeIfInstanceId(name, expectedOwnerInstanceId, true))) return false;
      this.options.db.run(sql`DELETE FROM agents WHERE agent_name = ${name}`);
      return true;
    });
  }

  async getConfig(name: string): Promise<AgentStoreConfig | null> {
    const builtin = await this.getTrustedBuiltinMeta(name);
    if (builtin) return this.builtinFiles.config(name);
    const config = await this.readCanonicalCustomConfigIfPresent(name);
    if (config) {
      return config.xMavis?.defaultWorkspaceDir
        ? { defaultWorkspaceDir: config.xMavis.defaultWorkspaceDir }
        : {};
    }
    return null;
  }

  async updateConfig(name: string, fields: Partial<AgentStoreConfig>): Promise<boolean> {
    const builtin = await this.getTrustedBuiltinMeta(name);
    if (builtin) return this.files.updateConfig(name, fields);
    if (await this.readCanonicalCustomConfigIfPresent(name)) {
      throw unsupportedCustomLegacyAsset('defaultWorkspaceDir');
    }
    if (!builtin && !(await this.hasLegacyCustomRow(name))) {
      return false;
    }
    return this.files.updateConfig(name, fields);
  }

  async getIdentity(name: string): Promise<AgentStoreIdentity | null> {
    const builtin = await this.getTrustedBuiltinMeta(name);
    if (builtin) return this.readStoredIdentity(name);
    const config = await this.readCanonicalCustomConfigIfPresent(name);
    if (config) {
      return {
        ...(config.xMavis?.displayName ? { displayName: config.xMavis.displayName } : {}),
        description: config.description,
        ...(config.xMavis?.avatar ? { avatar: config.xMavis.avatar } : {}),
      };
    }
    return null;
  }

  async readCustomAvatar(name: string): Promise<AgentAvatarAsset | undefined> {
    const builtin = await this.getTrustedBuiltinMeta(name);
    if (builtin || !(await this.readCanonicalCustomConfigIfPresent(name))) return undefined;
    return this.files.readCanonicalAvatar(name);
  }

  /** Startup-only legacy candidates: non-Builtin rows plus safe file-only Custom directories. */
  async listLegacyCustomAgents(): Promise<AgentStoreMeta[]> {
    const rows = this.options.db.all<AgentRow>(
      sql`SELECT ${AGENT_SELECT} FROM agents ORDER BY created_at DESC, agent_name ASC`,
    );
    const rowNames = new Set(rows.map((row) => row.agentName));
    const fileOnlyCandidates = (await this.files.listDirectCustomAgentNames())
      .filter((name) => !rowNames.has(name) && !isReservedName(name))
      .map((name) => ({
        name,
        agentRole: 'worker',
        creationSource: 'manual' as const,
        greetingSent: false,
        createdAtMs: 0,
        updatedAtMs: 0,
      }));
    return [
      ...rows
        .map((row) => this.toMeta(row))
        .filter(
          (meta) =>
            !isTrustedBuiltin(meta.creationSource) &&
            !isPrimaryFamilyName(meta.name, PRIMARY_AGENT_NAME),
        ),
      ...fileOnlyCandidates,
    ];
  }

  /** Repairs only a missing runtime row; canonical config remains untouched. */
  reconcileCanonicalCustomAgent(input: AgentStoreInsert): Promise<boolean> {
    return this.reconcileCanonicalCustomRuntimeState(input);
  }

  /** Startup repair for file-only Custom Agents. */
  async reconcileCanonicalCustomAgents(): Promise<number> {
    const entries = await this.files.listCanonicalCustomAgents();
    let reconciled = 0;
    for (const entry of entries) {
      const didReconcile = await this.reconcileCanonicalCustomRuntimeState({
        name: entry.name,
        agentRole: 'worker',
        creationSource: 'manual',
        createdAtMs: entry.createdAtMs,
        updatedAtMs: entry.updatedAtMs,
      });
      if (didReconcile) reconciled += 1;
    }
    return reconciled;
  }

  async materializeLegacyCustomAgent(
    name: string,
  ): Promise<'already-canonical' | 'materialized' | 'not-legacy'> {
    const result = await this.materializeLegacyCustomAgentForStartup(name);
    return legacyMaterializationOutcome(result.outcome);
  }

  async materializeLegacyCustomAgentForStartup(
    name: string,
  ): Promise<LegacyCustomAgentMaterializationResult> {
    if (isPrimaryFamilyName(name, PRIMARY_AGENT_NAME)) {
      return legacyMaterializationResult('not_legacy');
    }
    const row = this.options.db.get<AgentRow>(
      sql`SELECT ${AGENT_SELECT} FROM agents WHERE agent_name = ${name}`,
    );
    if (
      (row && isTrustedBuiltin(normalizeCreationSource(row.creationSource))) ||
      (!row && isReservedName(name))
    ) {
      return legacyMaterializationResult('not_legacy');
    }
    return this.files.withLock(name, async () =>
      this.materializeLegacyCustomAgentLocked(
        name,
        Boolean(row),
        !(await this.identityReceipt.isCompleted()),
      ),
    );
  }

  completeLegacyCustomIdentityReconciliation(): Promise<void> {
    return this.identityReceipt.complete();
  }

  private async publishCustomConfig(input: AgentStoreInsert): Promise<PublishedCustomConfig> {
    return this.files.withLock(input.name, async () => {
      const avatar = await this.files.prepareCustomCreateAvatar(input.name, input.avatar, true);
      let config: Omit<CanonicalAgentConfig, 'diagnostics'> | undefined;
      let published = false;
      try {
        config = canonicalConfigForInsert(input, avatar?.reference);
        const outcome = await this.files.publishCanonicalConfigIfAbsent(input.name, config, true);
        if (outcome === 'published') {
          // Publish the incarnation in the same create queue as agent.md. A
          // stale Config editor cannot then survive delete + same-name create.
          published = true;
          const instanceId = await this.files.getOrCreateCustomAgentInstanceId(input.name, true);
          return { config, avatar, instanceId };
        }
        throw new AgentConfigError(
          'AGENT_CONFIG_INVALID',
          'agent.md',
          'Agent configuration exists without a matching runtime index.',
        );
      } catch (error) {
        if (input.initialDefinition !== undefined && published && config !== undefined) {
          await this.files.removeCanonicalConfigIfUnchanged(input.name, config, true);
        }
        if (avatar?.staged) {
          await this.files.removeStagedCustomAvatarIfUnchanged(input.name, avatar.staged, true);
        }
        throw error;
      }
    });
  }

  private insertIndexRow(input: AgentStoreInsert): void {
    const builtin = isTrustedBuiltin(input.creationSource);
    this.options.db.run(sql`
      INSERT INTO agents (
        agent_name, agent_role, framework_type, process_alive, harness_source_type,
        creation_source, main_session_id, enc_display_name, enc_description, enc_avatar,
        greeting_sent, created_at, updated_at
      )
      VALUES (
        ${input.name}, ${encodeAgentRoleForStorage(input.agentRole)}, ${'pi-agent'}, ${0}, ${''},
        ${input.creationSource}, ${input.rootSessionId ?? null},
        ${builtin ? encryptIdentityField(input.displayName) : null},
        ${builtin ? encryptIdentityField(input.description) : null},
        ${builtin ? encryptIdentityField(input.avatar) : null},
        ${0}, ${input.createdAtMs}, ${input.updatedAtMs}
      )
    `);
  }

  private async readCanonicalCustomConfigIfPresent(
    name: string,
  ): Promise<CanonicalAgentConfig | undefined> {
    if (isPrimaryFamilyName(name, PRIMARY_AGENT_NAME)) return undefined;
    if (isReservedName(name) && !(await this.hasLegacyCustomRow(name))) return undefined;
    try {
      return await this.getCanonicalConfig(name);
    } catch (error) {
      if (isConfigNotFound(error)) return undefined;
      throw error;
    }
  }

  private async getTrustedBuiltinMeta(name: string): Promise<AgentStoreMeta | undefined> {
    const row = this.options.db.get<AgentRow>(
      sql`SELECT ${AGENT_SELECT} FROM agents WHERE agent_name = ${name}`,
    );
    return row && isTrustedBuiltin(normalizeCreationSource(row.creationSource))
      ? this.toMeta(row)
      : undefined;
  }

  private async hasLegacyCustomRow(name: string): Promise<boolean> {
    const row = this.options.db.get<{ creationSource: string | null }>(
      sql`SELECT creation_source AS creationSource FROM agents WHERE agent_name = ${name}`,
    );
    return Boolean(row && !isTrustedBuiltin(normalizeCreationSource(row.creationSource)));
  }

  private hasExistingCustomRuntimeState(name: string): boolean {
    try {
      const row = this.options.db.get<{ creationSource: string | null }>(
        sql`SELECT creation_source AS creationSource FROM agents WHERE agent_name = ${name}`,
      );
      return Boolean(row && !isTrustedBuiltin(normalizeCreationSource(row.creationSource)));
    } catch {
      return false;
    }
  }

  private toCanonicalCustomMeta(
    name: string,
    runtimeMeta: AgentStoreMeta | undefined,
    file: CanonicalCustomAgentFile | undefined = undefined,
  ): AgentStoreMeta {
    return {
      name,
      ...canonicalCustomRuntimeFields(runtimeMeta),
      ...canonicalCustomTimestamps(runtimeMeta, file),
    };
  }

  private async reconcileCanonicalCustomRuntimeState(input: RuntimeIndexInput): Promise<boolean> {
    if (isTrustedBuiltin(input.creationSource)) return false;
    if (!(await this.readCanonicalCustomConfigIfPresent(input.name))) return false;
    const existing = this.options.db.get<AgentRow>(
      sql`SELECT ${AGENT_SELECT} FROM agents WHERE agent_name = ${input.name}`,
    );
    if (existing) return false;
    let result: unknown;
    try {
      result = this.options.db.run(sql`
        INSERT INTO agents (
          agent_name, agent_role, framework_type, process_alive, harness_source_type,
          creation_source, main_session_id, enc_display_name, enc_description, enc_avatar,
          greeting_sent, created_at, updated_at
        )
        VALUES (
          ${input.name}, ${encodeAgentRoleForStorage(input.agentRole)}, ${'pi-agent'}, ${0}, ${''},
          ${input.creationSource}, ${input.rootSessionId ?? null}, ${null}, ${null}, ${null},
          ${input.greetingSent ? 1 : 0}, ${input.createdAtMs}, ${input.updatedAtMs}
        )
        ON CONFLICT DO NOTHING
      `);
    } catch {
      throw runtimeStateUnavailable();
    }
    if (this.changes(result) > 0) return true;
    return false;
  }

  private async materializeLegacyCustomAgentLocked(
    name: string,
    rowBacked: boolean,
    allowLegacyIdentityRecovery: boolean,
  ): Promise<LegacyCustomAgentMaterializationResult> {
    const inspection = await this.inspectCustomConfigForMaterialization(name);
    if (inspection.alreadyCanonical) {
      return this.reconcileCanonicalCustomIdentity(
        name,
        inspection.canonical,
        allowLegacyIdentityRecovery,
      );
    }
    const legacy = await this.readLegacyMaterializationInput(
      name,
      inspection.plainSystemPrompt,
      allowLegacyIdentityRecovery,
    );
    if (!hasLegacyMaterializationEvidence(legacy, rowBacked)) {
      if (inspection.canonicalError) throw inspection.canonicalError;
      return legacyMaterializationResult('not_legacy');
    }
    await this.writeMaterializedCustomConfig(name, legacy);
    return legacyMaterializationResult(
      'materialized',
      legacy.identitySource,
      legacy.displayName ? ['display_name'] : [],
    );
  }

  private async reconcileCanonicalCustomIdentity(
    name: string,
    canonical: CanonicalAgentConfig | undefined,
    allowLegacyIdentityRecovery: boolean,
  ): Promise<LegacyCustomAgentMaterializationResult> {
    const systemPrompt = canonical?.systemPrompt.trim()
      ? undefined
      : trimmedValue(canonical?.description);
    const recovery = await this.readCanonicalIdentityRecovery(
      name,
      canonical,
      allowLegacyIdentityRecovery,
    );
    if (!systemPrompt && !recovery.displayName)
      return legacyMaterializationResult('already_canonical');
    const patched = await this.files.patchCanonicalCustomConfig(
      name,
      {
        ...(systemPrompt ? { systemPrompt } : {}),
        ...(recovery.displayName ? { displayName: recovery.displayName } : {}),
      },
      true,
    );
    return patched
      ? legacyMaterializationResult(
          systemPrompt ? 'materialized' : 'canonical_identity_reconciled',
          recovery.identitySource,
          [
            ...(systemPrompt ? ['system_prompt' as const] : []),
            ...(recovery.displayName ? ['display_name' as const] : []),
          ],
        )
      : legacyMaterializationResult('already_canonical');
  }

  private async readCanonicalIdentityRecovery(
    name: string,
    canonical: CanonicalAgentConfig | undefined,
    allowLegacyIdentityRecovery: boolean,
  ) {
    if (trimmedValue(canonical?.xMavis?.displayName)) {
      return { identitySource: 'none' as const, displayName: undefined };
    }
    return this.readDisplayNameRecovery(name, allowLegacyIdentityRecovery);
  }

  private async inspectCustomConfigForMaterialization(
    name: string,
  ): Promise<LegacyMaterializationInspection> {
    try {
      const canonical = await this.files.getCanonicalConfig(name);
      return { alreadyCanonical: true, canonical };
    } catch (error) {
      if (!(error instanceof AgentConfigError)) throw error;
      if (error.code === 'AGENT_CONFIG_NOT_FOUND') return { alreadyCanonical: false };
      if (error.code !== 'AGENT_CONFIG_INVALID') throw error;
      // Plain Markdown is an explicit pre-canonical shape. Frontmatter-shaped
      // content is a user-owned invalid canonical file and stays untouched.
      const plainSystemPrompt = await this.files.readLegacyPlainSystemPrompt(name);
      if (plainSystemPrompt === null) throw error;
      return { alreadyCanonical: false, plainSystemPrompt, canonicalError: error };
    }
  }

  private async readLegacyMaterializationInput(
    name: string,
    knownPlainSystemPrompt: string | null | undefined,
    allowLegacyIdentityRecovery: boolean,
  ): Promise<LegacyMaterializationInput> {
    const [config, persona, systemPrompt, identity, rowProvenance] = await Promise.all([
      this.files.getConfig(name),
      this.files.getPersona(name),
      knownPlainSystemPrompt === undefined
        ? this.files.readLegacyPlainSystemPrompt(name)
        : knownPlainSystemPrompt,
      this.readStoredIdentity(name),
      this.hasLegacyRowProvenance(name),
    ]);
    const recovery = await this.readDisplayNameRecovery(
      name,
      allowLegacyIdentityRecovery,
      identity,
      true,
    );
    return {
      config,
      persona,
      systemPrompt,
      identity,
      ...(recovery.displayName ? { displayName: recovery.displayName } : {}),
      identitySource: recovery.identitySource,
      rowProvenance,
    };
  }

  private async readDisplayNameRecovery(
    name: string,
    allowLegacySourceRecovery: boolean,
    knownTargetIdentity?: AgentStoreIdentity | null,
    allowTargetIdentityRecovery = allowLegacySourceRecovery,
  ): Promise<{
    readonly displayName?: string;
    readonly identitySource: LegacyCustomAgentIdentitySource;
  }> {
    if (!allowTargetIdentityRecovery) return { identitySource: 'none' };
    const targetIdentity =
      knownTargetIdentity === undefined ? await this.readStoredIdentity(name) : knownTargetIdentity;
    const targetDisplayName = trimmedValue(targetIdentity?.displayName);
    if (targetDisplayName) {
      return { displayName: targetDisplayName, identitySource: 'v2_target' };
    }
    if (!allowLegacySourceRecovery) return { identitySource: 'none' };
    const displayName = (await this.readLegacySourceDisplayNames()).get(name);
    return displayName
      ? { displayName, identitySource: 'legacy_source' }
      : { identitySource: 'none' };
  }

  private async readLegacySourceDisplayNames(): Promise<ReadonlyMap<string, string>> {
    this.legacySourceDisplayNames ??= this.loadLegacySourceDisplayNames();
    return this.legacySourceDisplayNames;
  }

  private async loadLegacySourceDisplayNames(): Promise<ReadonlyMap<string, string>> {
    const source = createLegacyAgentSource(this.options.dataDir).readAgents();
    if (source.status !== 'ready') return new Map<string, string>();
    const displayNames = new Map<string, string>();
    for (const row of source.rows) {
      if (typeof row.agent_name !== 'string') continue;
      const displayName = legacyDisplayName(row);
      if (displayName) displayNames.set(row.agent_name, displayName);
    }
    return displayNames;
  }

  private async writeMaterializedCustomConfig(
    name: string,
    legacy: LegacyMaterializationInput,
  ): Promise<void> {
    const xMavis = await this.materializedMavisConfig(name, legacy);
    const description = legacy.identity?.description?.trim() || legacy.displayName || name;
    // Initial conversion keeps the legacy prompt when present; otherwise it
    // recovers the description. Startup also fills an empty canonical body.
    const mergedPrompt = mergeLegacyPrompt(
      legacy.persona ?? undefined,
      legacy.systemPrompt ?? undefined,
    );
    const descriptionFallback = legacy.identity?.description?.trim() ?? '';
    await this.files.writeCanonicalConfig(
      name,
      {
        name,
        description,
        ...(xMavis ? { xMavis } : {}),
        systemPrompt: mergedPrompt || descriptionFallback,
      },
      true,
    );
  }

  private async materializedMavisConfig(
    name: string,
    legacy: LegacyMaterializationInput,
  ): Promise<CanonicalAgentMavisConfig | undefined> {
    const workspace = legacy.config?.defaultWorkspaceDir?.trim();
    const avatar = legacy.identity?.avatar?.trim();
    const canonicalAvatar = avatar
      ? await this.files.materializeLegacyAvatar(name, avatar)
      : undefined;
    const xMavis = {
      ...(legacy.displayName ? { displayName: legacy.displayName } : {}),
      ...(canonicalAvatar ? { avatar: canonicalAvatar } : {}),
      ...(workspace && isAbsolute(workspace) ? { defaultWorkspaceDir: workspace } : {}),
    };
    return Object.keys(xMavis).length > 0 ? xMavis : undefined;
  }

  private hasLegacyRowProvenance(name: string): boolean {
    const row = this.options.db.get<{
      frameworkType: string;
      configSyncedHash: string | null;
      opencodeConfigHash: string | null;
    }>(
      sql`
        SELECT framework_type AS frameworkType, config_synced_hash AS configSyncedHash,
               opencode_config_hash AS opencodeConfigHash
        FROM agents WHERE agent_name = ${name}
      `,
    );
    return Boolean(
      row &&
      (row.frameworkType !== 'pi-agent' ||
        row.configSyncedHash !== null ||
        row.opencodeConfigHash !== null),
    );
  }

  private async readStoredIdentity(name: string): Promise<AgentStoreIdentity | null> {
    const row = this.options.db.get<{
      displayName: string | null;
      description: string | null;
      avatar: string | null;
    }>(
      sql`
        SELECT enc_display_name AS displayName, enc_description AS description,
               enc_avatar AS avatar
        FROM agents WHERE agent_name = ${name}
      `,
    );
    if (!row) return null;
    const displayName = decryptIdentityField(row.displayName);
    const description = decryptIdentityField(row.description);
    const avatar = decryptIdentityField(row.avatar);
    const identity: AgentStoreIdentity = {
      ...(displayName === null ? {} : { displayName }),
      ...(description === null ? {} : { description }),
      ...(avatar === null ? {} : { avatar }),
    };
    return Object.keys(identity).length > 0 ? identity : null;
  }

  async updateIdentity(name: string, fields: Partial<AgentStoreIdentity>): Promise<boolean> {
    const assignments = [
      ...(Object.hasOwn(fields, 'displayName')
        ? [sql`enc_display_name = ${encryptIdentityField(fields.displayName)}`]
        : []),
      ...(Object.hasOwn(fields, 'description')
        ? [sql`enc_description = ${encryptIdentityField(fields.description)}`]
        : []),
      ...(Object.hasOwn(fields, 'avatar')
        ? [sql`enc_avatar = ${encryptIdentityField(fields.avatar)}`]
        : []),
    ];
    if (assignments.length === 0) return false;
    return (
      this.changes(
        this.options.db.run(
          sql`UPDATE agents SET ${sql.csv(assignments)} WHERE agent_name = ${name}`,
        ),
      ) > 0
    );
  }

  async deleteIdentity(name: string): Promise<boolean> {
    return (
      this.changes(
        this.options.db.run(sql`
          UPDATE agents
          SET enc_display_name = NULL, enc_description = NULL, enc_avatar = NULL
          WHERE agent_name = ${name}
        `),
      ) > 0
    );
  }

  async getPersona(name: string): Promise<string | null> {
    const meta = await this.get(name);
    return meta && isTrustedBuiltin(meta.creationSource) ? this.files.getPersona(name) : null;
  }

  updatePersona(name: string, text: string): Promise<void> {
    return this.files.updatePersona(name, text);
  }

  publishPersonaIfAbsent(name: string, text: string): Promise<AgentPromptPublicationOutcome> {
    return this.files.publishPersonaIfAbsent(name, text);
  }

  materializePersonaForTrustedBuiltin(
    name: string,
    text: string,
  ): Promise<AgentPromptMaterializationAction> {
    return this.files.materializePersonaForTrustedBuiltin(name, text);
  }

  deletePersona(name: string): Promise<boolean> {
    return this.files.deletePersona(name);
  }

  async getSystemPrompt(name: string): Promise<string | null> {
    const meta = await this.get(name);
    if (!meta) return null;
    if (isTrustedBuiltin(meta.creationSource)) return this.files.getSystemPrompt(name);
    return (await this.files.getCanonicalConfig(name)).systemPrompt;
  }

  updateSystemPrompt(name: string, text: string): Promise<void> {
    return this.files.updateSystemPrompt(name, text);
  }

  publishSystemPromptIfAbsent(name: string, text: string): Promise<AgentPromptPublicationOutcome> {
    return this.files.publishSystemPromptIfAbsent(name, text);
  }

  materializeSystemPromptForTrustedBuiltin(
    name: string,
    text: string,
  ): Promise<AgentPromptMaterializationAction> {
    return this.files.materializeSystemPromptForTrustedBuiltin(name, text);
  }

  deleteSystemPrompt(name: string): Promise<boolean> {
    return this.files.deleteSystemPrompt(name);
  }

  async updateAssets(input: AgentStoreAssetsUpdate): Promise<boolean> {
    const builtin = await this.getTrustedBuiltinMeta(input.name);
    if (builtin) return this.updateBuiltinAssets(input);
    if (await this.readCanonicalCustomConfigIfPresent(input.name)) {
      rejectUnsupportedCustomAssetPatch(input);
      return this.files.patchCanonicalCustomConfig(input.name, {
        ...(Object.hasOwn(input, 'description') ? { description: input.description } : {}),
        ...(Object.hasOwn(input, 'displayName') ? { displayName: input.displayName } : {}),
        ...(Object.hasOwn(input, 'avatar') ? { avatar: input.avatar } : {}),
      });
    }
    return false;
  }

  private async updateBuiltinAssets(input: AgentStoreAssetsUpdate): Promise<boolean> {
    return this.files.withLock(input.name, async () => {
      let changed = await this.updateIdentityAssets(input);
      changed = (await this.updatePromptAsset(input, 'persona')) || changed;
      changed = (await this.updatePromptAsset(input, 'systemPrompt')) || changed;
      changed = (await this.updateWorkspaceAsset(input)) || changed;
      if (changed) await this.update(input.name, { updatedAtMs: input.updatedAtMs });
      return changed;
    });
  }

  private async updateIdentityAssets(input: AgentStoreAssetsUpdate): Promise<boolean> {
    if (
      !Object.hasOwn(input, 'displayName') &&
      !Object.hasOwn(input, 'description') &&
      !Object.hasOwn(input, 'avatar')
    ) {
      return false;
    }
    return this.updateIdentity(input.name, {
      ...(Object.hasOwn(input, 'displayName')
        ? { displayName: input.displayName ?? undefined }
        : {}),
      ...(Object.hasOwn(input, 'description')
        ? { description: input.description ?? undefined }
        : {}),
      ...(Object.hasOwn(input, 'avatar') ? { avatar: input.avatar ?? undefined } : {}),
    });
  }

  private async updatePromptAsset(
    input: AgentStoreAssetsUpdate,
    asset: 'persona' | 'systemPrompt',
  ): Promise<boolean> {
    if (asset === 'persona') {
      if (!Object.hasOwn(input, 'persona')) return false;
      if (input.persona === null) return this.files.deletePersona(input.name, true);
      if (typeof input.persona !== 'string') return false;
      await this.files.updatePersona(input.name, input.persona, true);
      return true;
    }
    if (!Object.hasOwn(input, 'systemPrompt')) return false;
    if (input.systemPrompt === null) return this.files.deleteSystemPrompt(input.name, true);
    if (typeof input.systemPrompt !== 'string') return false;
    await this.files.updateSystemPrompt(input.name, input.systemPrompt, true);
    return true;
  }

  private async updateWorkspaceAsset(input: AgentStoreAssetsUpdate): Promise<boolean> {
    if (!Object.hasOwn(input, 'defaultWorkspaceDir')) return false;
    await this.files.updateConfig(
      input.name,
      { defaultWorkspaceDir: input.defaultWorkspaceDir ?? undefined },
      true,
    );
    return true;
  }

  getAgentDir(name: string): string {
    return this.files.agentDir(name);
  }

  async getCanonicalConfig(name: string): Promise<CanonicalAgentConfig> {
    if (isPrimaryFamilyName(name, PRIMARY_AGENT_NAME)) {
      throw new AgentConfigError(
        'AGENT_CONFIG_NOT_FOUND',
        'agent.md',
        'Agent configuration is missing.',
      );
    }
    try {
      return await this.files.getCanonicalConfig(name);
    } catch (error) {
      if (
        !(error instanceof AgentConfigError) ||
        error.code !== 'AGENT_CONFIG_INVALID' ||
        error.field !== 'frontmatter'
      ) {
        throw error;
      }
      // Startup normally migrates this historical shape. Keep the shared read
      // boundary resilient when an old raw agent.md reaches it first.
      if ((await this.materializeLegacyCustomAgent(name)) === 'not-legacy') throw error;
      return this.files.getCanonicalConfig(name);
    }
  }

  readCanonicalDocument(name: string, builtin = false): Promise<AgentCanonicalDocument> {
    return this.files.readCanonicalDocument(name, builtin);
  }

  readCustomCanonicalDocumentWithInstance(name: string): Promise<{
    readonly document: AgentCanonicalDocument;
    readonly ownerInstanceId: string;
  }> {
    return this.files.readCustomCanonicalDocumentWithInstance(name);
  }

  replaceCanonicalDocument(input: {
    readonly name: string;
    readonly content: string;
    readonly expectedRevision: string;
    readonly builtin?: boolean;
    readonly expectedInstanceId?: string;
    readonly missingContent?: string;
  }): Promise<AgentCanonicalDocument> {
    return this.files.replaceCanonicalDocument(input);
  }

  getOrCreateCustomAgentInstanceId(name: string): Promise<string> {
    return this.files.getOrCreateCustomAgentInstanceId(name);
  }

  writeCanonicalConfig(
    name: string,
    config: Omit<CanonicalAgentConfig, 'diagnostics'>,
  ): Promise<void> {
    return this.files.writeCanonicalConfig(name, config);
  }

  getBuiltinCanonicalConfig(name: string): Promise<CanonicalAgentConfig> {
    return this.files.getBuiltinCanonicalConfig(name);
  }

  writeBuiltinCanonicalConfig(...args: Parameters<BuiltinAgentFiles['seed']>) {
    return this.builtinFiles.seed(...args);
  }

  rewriteBuiltinCanonicalConfig(...args: Parameters<BuiltinAgentFiles['reload']>) {
    return this.builtinFiles.reload(...args);
  }

  replaceCorruptedBuiltinCanonicalConfig(...args: Parameters<BuiltinAgentFiles['repair']>) {
    return this.builtinFiles.repair(...args);
  }

  removeBuiltinCanonicalConfig(name: string): Promise<boolean> {
    return this.files.removeBuiltinCanonicalConfig(name);
  }

  private toMeta(row: AgentRow): AgentStoreMeta {
    const status = roleObservationStatus(row.agentRole);
    if (status) {
      const key = `${row.agentName}:${status}:${String(row.agentRole)}`;
      if (!this.observedRoles.has(key)) {
        this.observedRoles.add(key);
        try {
          this.options.facts?.onAgentRoleObservation?.({
            status,
            source: 'sqlite_decode',
            role: undefined,
          });
        } catch {
          // Observability cannot alter a read result.
        }
      }
    }
    return {
      name: row.agentName,
      agentRole: normalizeStoredAgentRole(row.agentRole),
      ...(row.mainSessionId ? { rootSessionId: row.mainSessionId } : {}),
      ...(row.sourceProject ? { sourceProject: row.sourceProject } : {}),
      ...(row.harnessSourceType ? { harnessSourceType: row.harnessSourceType } : {}),
      creationSource: normalizeCreationSource(row.creationSource),
      greetingSent: row.greetingSent === 1,
      pinned: row.pinned === 1,
      pinnedAtMs: row.pinnedAt,
      createdAtMs: row.createdAt,
      updatedAtMs: row.updatedAt,
    };
  }

  private changes(value: unknown): number {
    return typeof value === 'object' &&
      value !== null &&
      'changes' in value &&
      typeof value.changes === 'number'
      ? value.changes
      : 0;
  }
}

function rejectUnsupportedCustomAssetPatch(input: AgentStoreAssetsUpdate): void {
  for (const field of ['persona', 'systemPrompt', 'defaultWorkspaceDir'] as const) {
    if (Object.hasOwn(input, field)) throw unsupportedCustomLegacyAsset(field);
  }
}

function hasLegacyMaterializationEvidence(
  input: LegacyMaterializationInput,
  rowBacked: boolean,
): boolean {
  if (!rowBacked) return input.systemPrompt !== null;
  // A markerless plain agent.md is itself a known historical format. A
  // frontmatter-shaped file is excluded before this point, so it cannot be
  // silently reclassified as legacy just because SQLite happens to have a row.
  return (
    input.systemPrompt !== null ||
    input.config !== null ||
    input.persona !== null ||
    input.identity !== null ||
    input.displayName !== undefined ||
    input.rowProvenance
  );
}

function legacyMaterializationResult(
  outcome: LegacyCustomAgentMaterializationResult['outcome'],
  identitySource: LegacyCustomAgentIdentitySource = 'none',
  recoveredFields: LegacyCustomAgentMaterializationResult['recoveredFields'] = [],
): LegacyCustomAgentMaterializationResult {
  return { outcome, identitySource, recoveredFields };
}

function legacyMaterializationOutcome(
  outcome: LegacyCustomAgentMaterializationResult['outcome'],
): 'already-canonical' | 'materialized' | 'not-legacy' {
  switch (outcome) {
    case 'materialized':
      return 'materialized';
    case 'not_legacy':
      return 'not-legacy';
    case 'canonical_identity_reconciled':
    case 'already_canonical':
      return 'already-canonical';
  }
}

function legacyDisplayName(row: LegacyAgentRow): string | undefined {
  return typeof row.enc_display_name === 'string'
    ? trimmedValue(decryptIdentityField(row.enc_display_name))
    : undefined;
}

function trimmedValue(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function isTrustedBuiltin(source: AgentStoreMeta['creationSource']): boolean {
  return source === 'builtin';
}

function normalizeCreationSource(value: string | null): 'manual' | 'auto' | 'builtin' {
  return value === 'auto' || value === 'builtin' ? value : 'manual';
}
