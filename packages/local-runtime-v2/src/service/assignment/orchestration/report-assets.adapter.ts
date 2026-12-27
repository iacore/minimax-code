import { declaredArtifactRole, isHttpUrl, type DeliverAssetRole } from '@mavis/shared/asset-markup';
import type { AppDb } from '../../../infra/db/client.js';
import { sql } from '../../../infra/db/sql.js';

/**
 * Read deliveries from the same session asset index used by the catalog: each path once, in
 * the order it was first delivered, with the role its latest declaring delivery gave it.
 * Standalone `<media />` tags enter the report only when they declare an artifact role or are
 * already-admitted `http(s)://` link artifacts, keeping plain inline local media out.
 */
export function readAssignmentAssets(
  db: AppDb,
  sessionId: string,
  turnId?: string,
): { path: string; role?: DeliverAssetRole }[] {
  const ids = turnId
    ? db
        .all<{ id: string }>(
          sql`SELECT msg_id AS id FROM local_runtime_message_rows WHERE session_id = ${sessionId} AND turn_id = ${turnId}`,
        )
        .map((row) => row.id)
    : undefined;
  const rows = db.all<{
    path: string;
    sourceTag: string;
    dataJson: string;
  }>(
    sql`
      SELECT path AS path, source_tag AS sourceTag, data_json AS dataJson
      FROM local_runtime_session_assets
      WHERE session_id = ${sessionId}
        AND source_tag IN ('deliver-assets', 'media')
        ${ids ? sql`AND ${sql.in('msg_id', ids)}` : sql.literal('')}
      ORDER BY message_created_at_ms ASC, id ASC
    `,
  );
  const roles = new Map<string, DeliverAssetRole | undefined>();
  for (const row of rows) {
    const role = declaredArtifactRole(row.dataJson);
    if (row.sourceTag !== 'deliver-assets' && !isHttpUrl(row.path) && role === undefined) {
      continue;
    }
    if (!roles.has(row.path) || role) roles.set(row.path, role ?? roles.get(row.path));
  }
  return [...roles].map(([path, role]) => (role ? { path, role } : { path }));
}
