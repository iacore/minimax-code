import { sql } from '../../../../infra/db/sql.js';
import type {
  LegacySessionMigrationRepository,
  LegacySessionMigrationRepositoryOptions,
  LegacyMigrationRecord,
  LegacyMigrationStatus,
} from './contract.js';

export function createLegacySessionMigrationRepository(
  options: LegacySessionMigrationRepositoryOptions,
): LegacySessionMigrationRepository {
  return new DrizzleLegacySessionMigrationRepository(options);
}
class DrizzleLegacySessionMigrationRepository implements LegacySessionMigrationRepository {
  constructor(private readonly options: LegacySessionMigrationRepositoryOptions) {}
  async getByLegacySessionId(legacySessionId: string) {
    const row = this.options.db.get<LegacyMigrationRow>(
      sql`SELECT ${LEGACY_MIGRATION_COLUMNS}
        FROM local_runtime_legacy_migrations WHERE legacy_session_id = ${legacySessionId}`,
    );
    return row ? decode(row) : undefined;
  }
  async getByLocalSessionId(localSessionId: string) {
    const row = this.options.db.get<LegacyMigrationRow>(
      sql`SELECT ${LEGACY_MIGRATION_COLUMNS}
        FROM local_runtime_legacy_migrations WHERE local_session_id = ${localSessionId}`,
    );
    return row ? decode(row) : undefined;
  }
  async listAll() {
    return this.options.db
      .all<LegacyMigrationRow>(
        sql`SELECT ${LEGACY_MIGRATION_COLUMNS}
          FROM local_runtime_legacy_migrations
          ORDER BY migrated_at_ms DESC, legacy_session_id ASC`,
      )
      .map(decode);
  }
  async upsert(record: LegacyMigrationRecord) {
    validate(record);
    const values = encode(record);
    this.options.db.run(
      sql`INSERT INTO local_runtime_legacy_migrations
        (legacy_session_id, local_session_id, legacy_daemon_session_id, legacy_framework_session_id,
         source_runtime, status, migrated_at_ms, source_updated_at_ms, source_fingerprint,
         source_schema_fingerprint, source_checksum, display_checksum, pi_history_strategy,
         pi_history_converter_version, source_manifest_json, source_message_count,
         imported_message_count, report_json, ledger_imported_at_ms, projection_ready_at_ms,
         display_ready_at_ms, pi_history_ready_at_ms, warnings_json, error_json)
        VALUES (
          ${values.legacySessionId}, ${values.localSessionId}, ${values.legacyDaemonSessionId},
          ${values.legacyFrameworkSessionId}, ${values.sourceRuntime}, ${values.status},
          ${values.migratedAtMs}, ${values.sourceUpdatedAtMs}, ${values.sourceFingerprint},
          ${values.sourceSchemaFingerprint}, ${values.sourceChecksum}, ${values.displayChecksum},
          ${values.piHistoryStrategy}, ${values.piHistoryConverterVersion},
          ${values.sourceManifestJson}, ${values.sourceMessageCount},
          ${values.importedMessageCount}, ${values.reportJson}, ${values.ledgerImportedAtMs},
          ${values.projectionReadyAtMs}, ${values.displayReadyAtMs}, ${values.piHistoryReadyAtMs},
          ${values.warningsJson}, ${values.errorJson}
        )
        ON CONFLICT (legacy_session_id) DO UPDATE SET
          legacy_session_id = excluded.legacy_session_id,
          local_session_id = excluded.local_session_id,
          legacy_daemon_session_id = excluded.legacy_daemon_session_id,
          legacy_framework_session_id = excluded.legacy_framework_session_id,
          source_runtime = excluded.source_runtime,
          status = excluded.status,
          migrated_at_ms = excluded.migrated_at_ms,
          source_updated_at_ms = excluded.source_updated_at_ms,
          source_fingerprint = excluded.source_fingerprint,
          source_schema_fingerprint = excluded.source_schema_fingerprint,
          source_checksum = excluded.source_checksum,
          display_checksum = excluded.display_checksum,
          pi_history_strategy = excluded.pi_history_strategy,
          pi_history_converter_version = excluded.pi_history_converter_version,
          source_manifest_json = excluded.source_manifest_json,
          source_message_count = excluded.source_message_count,
          imported_message_count = excluded.imported_message_count,
          report_json = excluded.report_json,
          ledger_imported_at_ms = excluded.ledger_imported_at_ms,
          projection_ready_at_ms = excluded.projection_ready_at_ms,
          display_ready_at_ms = excluded.display_ready_at_ms,
          pi_history_ready_at_ms = excluded.pi_history_ready_at_ms,
          warnings_json = excluded.warnings_json,
          error_json = excluded.error_json`,
    );
  }
  async markDeleted(sessionId: string) {
    return this.options.db.transaction(
      (tx) => {
        const migratedAtMs = (this.options.nowMs ?? Date.now)();
        const byLocal = tx.run(
          sql`UPDATE local_runtime_legacy_migrations
            SET status = 'deleted', migrated_at_ms = ${migratedAtMs}, error_json = NULL
            WHERE local_session_id = ${sessionId}`,
        );
        if (byLocal.changes > 0) return true;
        return (
          tx.run(
            sql`UPDATE local_runtime_legacy_migrations
              SET status = 'deleted', migrated_at_ms = ${migratedAtMs}, error_json = NULL
              WHERE legacy_session_id = ${sessionId}`,
          ).changes > 0
        );
      },
      { behavior: 'immediate' },
    );
  }
}

const LEGACY_MIGRATION_COLUMNS = sql`legacy_session_id AS legacySessionId,
  local_session_id AS localSessionId,
  legacy_daemon_session_id AS legacyDaemonSessionId,
  legacy_framework_session_id AS legacyFrameworkSessionId,
  source_runtime AS sourceRuntime,
  status,
  migrated_at_ms AS migratedAtMs,
  source_updated_at_ms AS sourceUpdatedAtMs,
  source_fingerprint AS sourceFingerprint,
  source_schema_fingerprint AS sourceSchemaFingerprint,
  source_checksum AS sourceChecksum,
  display_checksum AS displayChecksum,
  pi_history_strategy AS piHistoryStrategy,
  pi_history_converter_version AS piHistoryConverterVersion,
  source_manifest_json AS sourceManifestJson,
  source_message_count AS sourceMessageCount,
  imported_message_count AS importedMessageCount,
  report_json AS reportJson,
  ledger_imported_at_ms AS ledgerImportedAtMs,
  projection_ready_at_ms AS projectionReadyAtMs,
  display_ready_at_ms AS displayReadyAtMs,
  pi_history_ready_at_ms AS piHistoryReadyAtMs,
  warnings_json AS warningsJson,
  error_json AS errorJson`;

interface LegacyMigrationRow {
  readonly legacySessionId: string;
  readonly localSessionId: string;
  readonly legacyDaemonSessionId: string | null;
  readonly legacyFrameworkSessionId: string | null;
  readonly sourceRuntime: string;
  readonly status: string;
  readonly migratedAtMs: number;
  readonly sourceUpdatedAtMs: number | null;
  readonly sourceFingerprint: string | null;
  readonly sourceSchemaFingerprint: string | null;
  readonly sourceChecksum: string | null;
  readonly displayChecksum: string | null;
  readonly piHistoryStrategy: string | null;
  readonly piHistoryConverterVersion: number | null;
  readonly sourceManifestJson: string | null;
  readonly sourceMessageCount: number | null;
  readonly importedMessageCount: number | null;
  readonly reportJson: string | null;
  readonly ledgerImportedAtMs: number | null;
  readonly projectionReadyAtMs: number | null;
  readonly displayReadyAtMs: number | null;
  readonly piHistoryReadyAtMs: number | null;
  readonly warningsJson: string | null;
  readonly errorJson: string | null;
}

function encode(record: LegacyMigrationRecord) {
  return {
    legacySessionId: record.legacySessionId,
    localSessionId: record.localSessionId,
    legacyDaemonSessionId: record.legacyDaemonSessionId ?? record.legacySessionId,
    legacyFrameworkSessionId: nullable(record.legacyFrameworkSessionId),
    sourceRuntime: record.sourceRuntime,
    status: record.status,
    migratedAtMs: record.migratedAtMs,
    sourceUpdatedAtMs: nullable(record.sourceUpdatedAtMs),
    sourceFingerprint: nullable(record.sourceFingerprint),
    sourceSchemaFingerprint: nullable(record.sourceSchemaFingerprint),
    sourceChecksum: nullable(record.sourceChecksum),
    displayChecksum: nullable(record.displayChecksum),
    piHistoryStrategy: nullable(record.piHistoryStrategy),
    piHistoryConverterVersion: nullable(record.piHistoryConverterVersion),
    sourceManifestJson: json(record.sourceManifest),
    sourceMessageCount: nullable(record.sourceMessageCount),
    importedMessageCount: nullable(record.importedMessageCount),
    reportJson: json(record.report),
    ledgerImportedAtMs: nullable(record.ledgerImportedAtMs),
    projectionReadyAtMs: nullable(record.projectionReadyAtMs),
    displayReadyAtMs: nullable(record.displayReadyAtMs),
    piHistoryReadyAtMs: nullable(record.piHistoryReadyAtMs),
    warningsJson: record.warnings?.length ? JSON.stringify(record.warnings) : null,
    errorJson: json(record.error),
  };
}
function decode(row: LegacyMigrationRow): LegacyMigrationRecord {
  if (row.sourceRuntime !== 'opencode' || !status(row.status)) {
    throw new Error(`Legacy migration audit is corrupt: ${row.legacySessionId}`);
  }
  return {
    legacySessionId: row.legacySessionId,
    localSessionId: row.localSessionId,
    ...(row.legacyDaemonSessionId ? { legacyDaemonSessionId: row.legacyDaemonSessionId } : {}),
    ...(row.legacyFrameworkSessionId
      ? { legacyFrameworkSessionId: row.legacyFrameworkSessionId }
      : {}),
    sourceRuntime: 'opencode',
    status: row.status,
    migratedAtMs: row.migratedAtMs,
    ...numberField('sourceUpdatedAtMs', row.sourceUpdatedAtMs),
    ...stringField('sourceFingerprint', row.sourceFingerprint),
    ...stringField('sourceSchemaFingerprint', row.sourceSchemaFingerprint),
    ...stringField('sourceChecksum', row.sourceChecksum),
    ...stringField('displayChecksum', row.displayChecksum),
    ...stringField('piHistoryStrategy', row.piHistoryStrategy),
    ...numberField('piHistoryConverterVersion', row.piHistoryConverterVersion),
    ...jsonField('sourceManifest', row.sourceManifestJson),
    ...numberField('sourceMessageCount', row.sourceMessageCount),
    ...numberField('importedMessageCount', row.importedMessageCount),
    ...jsonField('report', row.reportJson),
    ...numberField('ledgerImportedAtMs', row.ledgerImportedAtMs),
    ...numberField('projectionReadyAtMs', row.projectionReadyAtMs),
    ...numberField('displayReadyAtMs', row.displayReadyAtMs),
    ...numberField('piHistoryReadyAtMs', row.piHistoryReadyAtMs),
    ...(row.warningsJson ? { warnings: parseWarnings(row.warningsJson) } : {}),
    ...jsonField('error', row.errorJson),
  };
}
function validate(record: LegacyMigrationRecord) {
  if (
    !record.legacySessionId ||
    !record.localSessionId ||
    record.sourceRuntime !== 'opencode' ||
    !status(record.status) ||
    !Number.isSafeInteger(record.migratedAtMs)
  )
    throw new TypeError('Invalid Legacy migration audit record');
}
function status(value: string): value is LegacyMigrationStatus {
  return ['discovered', 'metadata', 'migrated', 'failed', 'deleted'].includes(value);
}
function json(value: unknown) {
  return value === undefined ? null : JSON.stringify(value);
}
function nullable<T>(value: T | undefined): T | null {
  return value === undefined ? null : value;
}
function parse(raw: string) {
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error('Legacy migration JSON is corrupt', { cause: error });
  }
}
function parseWarnings(raw: string) {
  const value = parse(raw);
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error('Legacy migration warnings are corrupt');
  }
  return value;
}
function numberField<Key extends string>(key: Key, value: number | null) {
  return value === null ? {} : ({ [key]: value } as Record<Key, number>);
}
function stringField<Key extends string>(key: Key, value: string | null) {
  return value === null ? {} : ({ [key]: value } as Record<Key, string>);
}
function jsonField<Key extends string>(key: Key, value: string | null) {
  return value === null ? {} : ({ [key]: parse(value) } as Record<Key, unknown>);
}
