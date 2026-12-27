import type { BunnyDb, BunnyTx } from '../../../../infra/db/bunny-store.js';
import type { bunnyArtifactLibrary } from '../../../../infra/db/schema/bunny-store.js';
import { sql } from '../../../../infra/db/sql.js';

/** Rows per insert statement, well below SQLite's bound-variable limit. */
const CHUNK = 100;

type ImportRow = typeof bunnyArtifactLibrary.$inferSelect;

const IMPORT_COLUMNS = sql`id, asset_key AS assetKey, name, path, category, workspace_dir AS workspaceDir, space_id AS spaceId, imported_at_ms AS importedAtMs, updated_at_ms AS updatedAtMs`;

/**
 * The library's part of resetting the coordinator's work, all in the Bunny store: spaces,
 * their Session links and the imported files. Every write joins the caller's Bunny-store
 * transaction.
 */
export interface LibraryReset {
  /** Every space row as stored. */
  spaces(): { id: string; name: string }[];
  /** Session links, of one space or of all. */
  links(spaceId?: string): { sessionId: string; spaceId: string }[];
  /** Imported files that belong to these spaces. */
  imports(spaceIds: readonly string[]): ImportRow[];
  /** Removes every space and Session link, and the imported files of `spaceIds`. */
  clear(tx: BunnyTx, spaceIds: readonly string[]): void;
  /** Puts back imported files a backup recorded; a row with the same key that exists now is kept. */
  restoreImports(tx: BunnyTx, rows: readonly ImportRow[] | undefined): void;
  /**
   * Removes one space with its Session links, or every space when `spaceId` is absent. The
   * imported files keep their rows and fall back to no space.
   */
  detach(tx: BunnyTx, spaceId?: string): void;
}

export function createLibraryReset(bunny: BunnyDb): LibraryReset {
  return {
    spaces: () =>
      bunny
        .all<{ id: string; name: string }>(sql`SELECT id, name FROM local_runtime_task_spaces`)
        .map((space) => ({ id: space.id, name: space.name })),
    links: (spaceId) =>
      bunny.all<{ sessionId: string; spaceId: string }>(
        sql`SELECT session_id AS sessionId, space_id AS spaceId FROM local_runtime_task_space_sessions
          ${spaceId === undefined ? sql.literal('') : sql`WHERE space_id = ${spaceId}`}`,
      ),
    imports: (spaceIds) =>
      bunny.all<ImportRow>(
        sql`SELECT ${IMPORT_COLUMNS} FROM local_runtime_artifact_library
          WHERE ${sql.in('space_id', [...spaceIds])}`,
      ),
    clear: (tx, spaceIds) => {
      tx.run(sql`DELETE FROM local_runtime_task_space_sessions`);
      tx.run(sql`DELETE FROM local_runtime_task_spaces`);
      tx.run(
        sql`DELETE FROM local_runtime_artifact_library WHERE ${sql.in('space_id', [...spaceIds])}`,
      );
    },
    restoreImports: (tx, rows = []) => {
      for (let start = 0; start < rows.length; start += CHUNK) {
        const values = rows
          .slice(start, start + CHUNK)
          .map(
            (row) =>
              sql`(${row.id}, ${row.assetKey}, ${row.name}, ${row.path}, ${row.category}, ${row.workspaceDir}, ${row.spaceId}, ${row.importedAtMs}, ${row.updatedAtMs})`,
          );
        tx.run(
          sql`INSERT INTO local_runtime_artifact_library
            (id, asset_key, name, path, category, workspace_dir, space_id, imported_at_ms, updated_at_ms)
            VALUES ${sql.join(', ', false)(values)}
            ON CONFLICT DO NOTHING`,
        );
      }
    },
    detach: (tx, spaceId) => {
      if (spaceId === undefined) {
        tx.run(sql`DELETE FROM local_runtime_task_space_sessions`);
        tx.run(sql`DELETE FROM local_runtime_task_spaces`);
        tx.run(sql`UPDATE local_runtime_artifact_library SET space_id = NULL`);
        return;
      }
      tx.run(sql`DELETE FROM local_runtime_task_space_sessions WHERE space_id = ${spaceId}`);
      tx.run(sql`DELETE FROM local_runtime_task_spaces WHERE id = ${spaceId}`);
      tx.run(
        sql`UPDATE local_runtime_artifact_library SET space_id = NULL WHERE space_id = ${spaceId}`,
      );
    },
  };
}
