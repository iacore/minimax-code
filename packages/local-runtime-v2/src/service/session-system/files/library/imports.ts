import type { BunnyDb } from '../../../../infra/db/bunny-store.js';
import type { bunnyArtifactLibrary } from '../../../../infra/db/schema/bunny-store.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import type {
  ArtifactCatalogRow,
  ArtifactCategory,
  ImportedArtifacts,
} from '../repo/artifact-catalog.js';

type ImportRow = typeof bunnyArtifactLibrary.$inferSelect;

const IMPORT_COLUMNS = sql`id, asset_key AS assetKey, name, path, category, workspace_dir AS workspaceDir, space_id AS spaceId, imported_at_ms AS importedAtMs, updated_at_ms AS updatedAtMs`;

/** An imported file in catalog shape: no session, so nothing to open as its source. */
function catalogRow(row: ImportRow): ArtifactCatalogRow {
  return {
    assetKey: row.assetKey,
    name: row.name,
    category: row.category as ArtifactCategory,
    path: row.path,
    sessionId: '',
    sessionTitle: '',
    sessionArchived: 0,
    workspaceDir: row.workspaceDir,
    messageId: '',
    deliveredAtMs: row.importedAtMs,
    spaceId: row.spaceId,
    updatedAtMs: row.updatedAtMs,
    origin: 'import',
    sourceAvailable: 0,
    externalDelivery: 0,
    assetIndex: 0,
    dataJson: null,
  };
}

/**
 * The files the user imported into spaces, read from the Bunny store in the catalog's order.
 * Their session ID is empty, so a cursor taken from a session delivery of the same time lets
 * every import of that time through, and one taken from an import compares asset keys.
 */
export function createImportedArtifacts(bunny: BunnyDb): ImportedArtifacts {
  return {
    page: ({ spaceId, before, limit }) => {
      const conditions: SqlFragment[] = [];
      if (spaceId) conditions.push(sql`space_id = ${spaceId}`);
      if (before) {
        const sameTime =
          before.session === ''
            ? sql`(imported_at_ms = ${before.time} AND asset_key < ${before.key})`
            : sql`imported_at_ms = ${before.time}`;
        conditions.push(sql`(imported_at_ms < ${before.time} OR ${sameTime})`);
      }
      const where = conditions.length ? sql`WHERE ${sql.and(conditions)}` : sql.literal('');
      return bunny
        .all<ImportRow>(
          sql`SELECT ${IMPORT_COLUMNS} FROM local_runtime_artifact_library ${where}
            ORDER BY imported_at_ms DESC, asset_key DESC LIMIT ${limit + 1}`,
        )
        .map(catalogRow);
    },
    find: (assetKey) => {
      const row = bunny.get<ImportRow>(
        sql`SELECT ${IMPORT_COLUMNS} FROM local_runtime_artifact_library WHERE asset_key = ${assetKey} LIMIT 1`,
      );
      return row ? catalogRow(row) : undefined;
    },
    countsBySpace: () =>
      bunny.all<{ readonly spaceId: string | null; readonly count: number }>(
        sql`SELECT space_id AS spaceId, COUNT(*) AS count FROM local_runtime_artifact_library GROUP BY space_id`,
      ),
  };
}
