import type { AppDb } from '../../../../infra/db/client.js';
import { sql } from '../../../../infra/db/sql.js';

export type SessionFileSyncSource = Pick<
  SessionFileSyncRecord,
  'sessionId' | 'path' | 'nodeId' | 'updatedAtMs' | 'sha256'
> & { accountId?: string };

/** One local file (by real path) and the cloud asset node it was last uploaded to. */
export interface SessionFileSyncRecord {
  readonly sessionId: string;
  readonly path: string;
  readonly nodeId: string;
  readonly accountId?: string | null;
  readonly sha256: string;
  /** File stat when `sha256` was known to match the file; -1 when it was not. */
  readonly size: number;
  readonly mtimeMs: number;
  readonly drivePath: string | null;
  readonly updatedAtMs: number;
}

export interface SessionFileSyncRepository {
  querySources(input: {
    nodeIds?: readonly string[];
    offset: number;
    limit: number;
  }): Promise<SessionFileSyncSource[]>;
  invalidateSources(sources: readonly SessionFileSyncSource[]): Promise<SessionFileSyncSource[]>;
  bindOwner(sources: readonly SessionFileSyncSource[], accountId: string): Promise<void>;
  getByPaths(sessionId: string, paths: readonly string[]): Promise<SessionFileSyncRecord[]>;
  upsert(record: SessionFileSyncRecord): Promise<void>;
  /** Refreshes the cached stat after a hash confirmed the file is unchanged. */
  updateStat(input: {
    readonly sessionId: string;
    readonly path: string;
    readonly sha256: string;
    readonly size: number;
    readonly mtimeMs: number;
  }): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
}

/** Keeps every `IN (...)` well under SQLite's bound-parameter limit. */
const PATH_QUERY_CHUNK = 500;

const SYNC_COLUMNS = sql`session_id AS sessionId, path, node_id AS nodeId, sha256,
  size, mtime_ms AS mtimeMs, drive_path AS drivePath, updated_at_ms AS updatedAtMs,
  account_id AS accountId`;

export function createSessionFileSyncRepository(options: {
  readonly db: AppDb;
}): SessionFileSyncRepository {
  const { db } = options;
  return {
    async querySources({ nodeIds, offset, limit }) {
      const nodeFilter = nodeIds
        ? nodeIds.length === 0
          ? sql`AND 1=0`
          : sql`AND ${sql.in('sfs.node_id', [...nodeIds])}`
        : sql.literal('');
      const rows = db.all<{
        sessionId: string;
        path: string;
        nodeId: string;
        updatedAtMs: number;
        sha256: string;
        accountId: string | null;
      }>(
        sql`SELECT sfs.session_id AS sessionId, sfs.path AS path, sfs.node_id AS nodeId,
            sfs.updated_at_ms AS updatedAtMs, sfs.sha256 AS sha256, sfs.account_id AS accountId
          FROM local_runtime_session_file_syncs AS sfs
          INNER JOIN local_runtime_sessions AS sessions ON sfs.session_id = sessions.session_id
          WHERE sessions.columnar_version = 3
            AND sessions.visibility = 'visible'
            ${nodeFilter}
          ORDER BY sfs.updated_at_ms DESC, sfs.session_id ASC, sfs.path ASC
          LIMIT ${limit} OFFSET ${offset}`,
      );
      return rows.map((row) => ({ ...row, accountId: row.accountId ?? undefined }));
    },
    async invalidateSources(sources) {
      return db.transaction((tx) =>
        sources.flatMap((source) =>
          tx.all<{
            sessionId: string;
            path: string;
            nodeId: string;
            updatedAtMs: number;
            sha256: string;
          }>(
            sql`DELETE FROM local_runtime_session_file_syncs
              WHERE session_id = ${source.sessionId}
                AND path = ${source.path}
                AND node_id = ${source.nodeId}
                AND updated_at_ms = ${source.updatedAtMs}
                AND sha256 = ${source.sha256}
                AND ${
                  source.accountId
                    ? sql`account_id = ${source.accountId}`
                    : sql`account_id IS NULL`
                }
              RETURNING session_id AS sessionId, path AS path, node_id AS nodeId,
                updated_at_ms AS updatedAtMs, sha256 AS sha256`,
          ),
        ),
      );
    },
    async bindOwner(sources, accountId) {
      db.transaction((tx) => {
        for (const source of sources)
          tx.run(
            sql`UPDATE local_runtime_session_file_syncs
              SET account_id = ${accountId}
              WHERE session_id = ${source.sessionId}
                AND path = ${source.path}
                AND node_id = ${source.nodeId}
                AND updated_at_ms = ${source.updatedAtMs}
                AND sha256 = ${source.sha256}
                AND account_id IS NULL`,
          );
      });
    },
    async getByPaths(sessionId, paths) {
      const unique = [...new Set(paths)];
      const records: SessionFileSyncRecord[] = [];
      for (let start = 0; start < unique.length; start += PATH_QUERY_CHUNK) {
        const chunk = unique.slice(start, start + PATH_QUERY_CHUNK);
        records.push(
          ...db.all<SessionFileSyncRecord>(
            sql`SELECT ${SYNC_COLUMNS}
              FROM local_runtime_session_file_syncs
              WHERE session_id = ${sessionId} AND ${sql.in('path', chunk)}`,
          ),
        );
      }
      return records;
    },
    async upsert(record) {
      db.run(
        sql`INSERT INTO local_runtime_session_file_syncs
          (session_id, path, node_id, account_id, sha256, size, mtime_ms, drive_path, updated_at_ms)
          VALUES (
            ${record.sessionId}, ${record.path}, ${record.nodeId},
            ${record.accountId ?? null}, ${record.sha256}, ${record.size},
            ${record.mtimeMs}, ${record.drivePath}, ${record.updatedAtMs}
          )
          ON CONFLICT (session_id, path) DO UPDATE SET
            node_id = excluded.node_id,
            account_id = excluded.account_id,
            sha256 = excluded.sha256,
            size = excluded.size,
            mtime_ms = excluded.mtime_ms,
            drive_path = excluded.drive_path,
            updated_at_ms = max(updated_at_ms + 1, ${record.updatedAtMs})`,
      );
    },
    async updateStat(input) {
      // Guarded by sha256 so a concurrent re-upload's row is never stamped with this stat.
      db.run(
        sql`UPDATE local_runtime_session_file_syncs
          SET size = ${input.size}, mtime_ms = ${input.mtimeMs}
          WHERE session_id = ${input.sessionId}
            AND path = ${input.path}
            AND sha256 = ${input.sha256}`,
      );
    },
    async deleteSession(sessionId) {
      db.run(sql`DELETE FROM local_runtime_session_file_syncs WHERE session_id = ${sessionId}`);
    },
  };
}
