import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';
import type {
  FileApiUploadKey,
  FileApiUploadStore,
  FileApiUploadStoreSource,
  MessagesFileApiPatcherLogger,
} from '@mavis/harness';

/**
 * The Files API wiring of a product's model requests: the per-Session upload cache in the runtime
 * database, plus the product's fetch and logger. The Turn executor and the advisor both use it,
 * so their requests upload media the same way and share uploads.
 */
export function createFileApiRuntime(options: {
  readonly db: AppDb;
  readonly nowMs?: (() => number) | undefined;
  readonly product?:
    | { readonly fetchImpl?: typeof fetch; readonly logger?: MessagesFileApiPatcherLogger }
    | undefined;
}): {
  readonly uploadStores: FileApiUploadStoreSource;
  readonly fetchImpl?: typeof fetch;
  readonly logger?: MessagesFileApiPatcherLogger;
} {
  return {
    uploadStores: createFileApiUploadStoreSource({
      db: options.db,
      ...(options.nowMs ? { nowMs: options.nowMs } : {}),
    }),
    ...(options.product?.fetchImpl ? { fetchImpl: options.product.fetchImpl } : {}),
    ...(options.product?.logger ? { logger: options.product.logger } : {}),
  };
}

/** @internal Exported only for focused tests; production wiring uses {@link createFileApiRuntime}. */
export function createFileApiUploadStoreSource(options: {
  readonly db: AppDb;
  readonly nowMs?: () => number;
}): FileApiUploadStoreSource {
  const nowMs = options.nowMs ?? Date.now;
  return {
    forSession: (sessionId) => createSessionStore(options.db, sessionId, nowMs),
  };
}

interface FileApiUploadRow {
  readonly sessionId: string;
  readonly cacheKey: string;
  readonly contentHash: string;
  readonly endpointHash: string;
  readonly callerIdentityHash: string;
  readonly ttlSec: number;
  readonly fileId: string;
  readonly expiresAtMs: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

const FILE_API_UPLOAD_COLUMNS = sql.literal(`
  session_id AS sessionId, cache_key AS cacheKey, content_hash AS contentHash,
  endpoint_hash AS endpointHash, caller_identity_hash AS callerIdentityHash,
  ttl_sec AS ttlSec, file_id AS fileId, expires_at_ms AS expiresAtMs,
  created_at_ms AS createdAtMs, updated_at_ms AS updatedAtMs
`);

function createSessionStore(db: AppDb, sessionId: string, nowMs: () => number): FileApiUploadStore {
  return {
    get: (cacheKey, key) => {
      const row = db.get<FileApiUploadRow>(
        sql`SELECT ${FILE_API_UPLOAD_COLUMNS} FROM local_runtime_file_api_uploads
          WHERE session_id = ${sessionId} AND cache_key = ${cacheKey}`,
      );
      if (!row || !matchesKey(row, key)) return undefined;
      if (row.expiresAtMs <= nowMs()) {
        db.run(
          sql`DELETE FROM local_runtime_file_api_uploads
            WHERE session_id = ${sessionId} AND cache_key = ${cacheKey}`,
        );
        return undefined;
      }
      return { fileId: row.fileId, expiresAtMs: row.expiresAtMs };
    },
    set: (cacheKey, _entry, record) => {
      const now = nowMs();
      db.run(
        sql`INSERT INTO local_runtime_file_api_uploads (
            session_id, cache_key, content_hash, endpoint_hash, caller_identity_hash,
            ttl_sec, file_id, expires_at_ms, created_at_ms, updated_at_ms
          ) VALUES (
            ${sessionId}, ${cacheKey}, ${record.contentHash}, ${record.endpointHash},
            ${record.callerIdentityHash}, ${record.ttlSec}, ${record.fileId},
            ${record.expiresAtMs}, ${now}, ${now}
          )
          ON CONFLICT (session_id, cache_key) DO UPDATE SET
            content_hash = excluded.content_hash,
            endpoint_hash = excluded.endpoint_hash,
            caller_identity_hash = excluded.caller_identity_hash,
            ttl_sec = excluded.ttl_sec,
            file_id = excluded.file_id,
            expires_at_ms = excluded.expires_at_ms,
            updated_at_ms = excluded.updated_at_ms`,
      );
    },
  };
}

function matchesKey(row: FileApiUploadRow, key: FileApiUploadKey): boolean {
  return (
    row.contentHash === key.contentHash &&
    row.endpointHash === key.endpointHash &&
    row.callerIdentityHash === key.callerIdentityHash &&
    row.ttlSec === key.ttlSec
  );
}
