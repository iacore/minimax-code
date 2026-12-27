import { sql } from '../../../../infra/db/sql.js';
import type {
  HistoryMigrationCheckpoint,
  HistoryMigrationSource,
  HistoryPersistenceRepository,
  HistoryPersistenceRepositoryOptions,
} from './contract.js';

export function createHistoryPersistenceRepository(
  options: HistoryPersistenceRepositoryOptions,
): HistoryPersistenceRepository {
  return new DrizzleHistoryPersistenceRepository(options);
}
class DrizzleHistoryPersistenceRepository implements HistoryPersistenceRepository {
  constructor(private readonly options: HistoryPersistenceRepositoryOptions) {}
  async getCheckpoint(sessionId: string) {
    const row = this.options.db.get<HistoryCheckpointRow>(
      sql`SELECT session_id AS sessionId, migrated_at_ms AS migratedAtMs, source,
          message_count AS messageCount, target_revision AS targetRevision
        FROM local_runtime_pi_history_file_migrations WHERE session_id = ${sessionId}`,
    );
    return row ? decode(row) : undefined;
  }
  async upsertCheckpoint(checkpoint: HistoryMigrationCheckpoint) {
    writeHistoryCheckpointInTransaction(this.options.db, checkpoint);
  }
  async deleteSessionData(sessionId: string) {
    this.options.db.transaction((db) => {
      db.run(
        sql`DELETE FROM local_runtime_pi_history_file_migrations WHERE session_id = ${sessionId}`,
      );
      deleteLegacyHistoryRows(db, sessionId);
      deleteLegacyHistoryBlob(db, sessionId);
    });
  }
}

interface HistoryCheckpointRow {
  readonly sessionId: string;
  readonly migratedAtMs: number;
  readonly source: string;
  readonly messageCount: number;
  readonly targetRevision: string;
}

type OptionalHistoryTable =
  | 'local_runtime_pi_history_rows'
  | 'local_runtime_pi_history_row_migrations';

function deleteLegacyHistoryRows(db: HistoryPersistenceRepositoryOptions['db'], sessionId: string) {
  deleteOptional(db, 'local_runtime_pi_history_rows', sessionId);
  deleteOptional(db, 'local_runtime_pi_history_row_migrations', sessionId);
}

function deleteLegacyHistoryBlob(db: HistoryPersistenceRepositoryOptions['db'], sessionId: string) {
  const legacy = db.get<{ displayMessagesJson: string }>(
    sql`SELECT display_messages_json AS displayMessagesJson
      FROM local_runtime_messages WHERE session_id = ${sessionId}`,
  );
  if (legacy?.displayMessagesJson === '[]') {
    db.run(sql`DELETE FROM local_runtime_messages WHERE session_id = ${sessionId}`);
  } else if (legacy) {
    db.run(
      sql`UPDATE local_runtime_messages SET pi_history_json = '[]' WHERE session_id = ${sessionId}`,
    );
  }
}

function decode(row: HistoryCheckpointRow): HistoryMigrationCheckpoint {
  if (!isSource(row.source)) throw new Error(`Invalid History checkpoint source: ${row.source}`);
  return { ...row, source: row.source };
}
function validate(checkpoint: HistoryMigrationCheckpoint) {
  if (
    !checkpoint.sessionId ||
    !isSource(checkpoint.source) ||
    !Number.isSafeInteger(checkpoint.migratedAtMs) ||
    !Number.isSafeInteger(checkpoint.messageCount) ||
    checkpoint.messageCount < 0 ||
    !checkpoint.targetRevision
  ) {
    throw new TypeError('Invalid History migration checkpoint');
  }
}
function isSource(value: string): value is HistoryMigrationSource {
  return ['ledger-snapshot', 'sqlite-rows', 'sqlite-blob', 'empty'].includes(value);
}
function deleteOptional(
  db: HistoryPersistenceRepositoryOptions['db'],
  tableName: OptionalHistoryTable,
  sessionId: string,
) {
  try {
    if (tableName === 'local_runtime_pi_history_rows') {
      db.run(sql`DELETE FROM local_runtime_pi_history_rows WHERE session_id = ${sessionId}`);
    } else {
      db.run(
        sql`DELETE FROM local_runtime_pi_history_row_migrations WHERE session_id = ${sessionId}`,
      );
    }
  } catch (error) {
    if (!isMissingTable(error, tableName)) throw error;
  }
}

function isMissingTable(error: unknown, tableName: string): boolean {
  if (!error || typeof error !== 'object') return false;
  if ((error as { message?: unknown }).message === `no such table: ${tableName}`) return true;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && cause !== error && isMissingTable(cause, tableName)) return true;
  const reason = (error as { reason?: { cause?: unknown } }).reason;
  return Boolean(
    reason?.cause && reason.cause !== error && isMissingTable(reason.cause, tableName),
  );
}

export function writeHistoryCheckpointInTransaction(
  db: HistoryPersistenceRepositoryOptions['db'],
  checkpoint: HistoryMigrationCheckpoint,
): void {
  validate(checkpoint);
  db.run(
    sql`INSERT INTO local_runtime_pi_history_file_migrations
      (session_id, migrated_at_ms, source, message_count, target_revision)
      VALUES (
        ${checkpoint.sessionId}, ${checkpoint.migratedAtMs}, ${checkpoint.source},
        ${checkpoint.messageCount}, ${checkpoint.targetRevision}
      )
      ON CONFLICT (session_id) DO UPDATE SET
        migrated_at_ms = excluded.migrated_at_ms,
        source = excluded.source,
        message_count = excluded.message_count,
        target_revision = excluded.target_revision`,
  );
}
