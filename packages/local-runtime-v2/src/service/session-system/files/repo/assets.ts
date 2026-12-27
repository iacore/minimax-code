import { collectMessageAssetItems, getCloudDriveNodeId } from '@mavis/shared/asset-markup';
import { mkdir, copyFile, lstat, rm, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AppDb } from '../../../../infra/db/client.js';
import type { sessionAssets } from '../../../../infra/db/schema/messages.js';
import { sql } from '../../../../infra/db/sql.js';
import type { NormalizedDisplayMessage } from '../../messages/repo/contract.js';
import { decodeDisplayMessage, type MessageStorageRow } from '../../messages/repo/codec.js';
import type {
  SessionAssetPage,
  SessionAssetCopyInput,
  SessionAssetPageOptions,
  SessionAssetRepository,
  SessionAssetRepositoryOptions,
  SessionAssetIndexState,
  SessionAssetRecord,
} from './contract.js';
import { SESSION_ASSET_INDEX_VERSION } from '../index-policy.js';
import { decodeAssetCursor, encodeAssetCursor } from './cursor.js';
import {
  markAssetIndexCurrent,
  reconcileForkDisplayAssets,
  removeForkDisplayAssets,
  type ForkAssetProjection,
} from './fork-copy-projection.js';

const ASSET_COLUMNS = sql`id, session_id AS sessionId, msg_id AS messageId, role, message_created_at_ms AS messageCreatedAtMs, asset_index AS assetIndex, asset_key AS assetKey, source_tag AS sourceTag, path, name, asset_type AS assetType, artifact_id AS artifactId, drive_node_id AS driveNodeId, data_json AS dataJson, created_at_ms AS createdAtMs, updated_at_ms AS updatedAtMs`;
const INDEX_STATE_COLUMNS = sql`session_id AS sessionId, index_version AS indexVersion, indexed_through_message_row_id AS indexedThroughMessageRowId, indexed_at_ms AS indexedAtMs, status, error_json AS errorJson`;
const MESSAGE_COLUMNS = sql`id, session_id AS sessionId, msg_id AS messageId, role, turn_id AS turnId, source, source_context_json AS sourceContextJson, created_at_ms AS createdAtMs, data_json AS dataJson`;

export function replaceMessageAssets(
  db: AppDb,
  sessionId: string,
  message: NormalizedDisplayMessage,
  nowMs: number,
): void {
  db.run(
    sql`DELETE FROM local_runtime_session_assets WHERE session_id = ${sessionId} AND msg_id = ${message.msgId}`,
  );
  if (message.role !== 'assistant') return;
  const content = messageContent(message.dataJson);
  const wrapperKeys = new Set(
    collectMessageAssetItems(content, {
      includeStandaloneMedia: false,
      includeDeclaredLinks: true,
    }).map(assetKey),
  );
  collectMessageAssetItems(content, { includeDeclaredLinks: true }).forEach((asset, assetIndex) => {
    const key = assetKey(asset);
    if (!key) return;
    db.run(sql`
      INSERT INTO local_runtime_session_assets
        (session_id, msg_id, role, message_created_at_ms, asset_index, asset_key, source_tag, path, name, asset_type, artifact_id, drive_node_id, data_json, created_at_ms, updated_at_ms)
      VALUES (
        ${sessionId}, ${message.msgId}, ${message.role}, ${message.createdAtMs}, ${assetIndex}, ${key},
        ${wrapperKeys.has(key) ? 'deliver-assets' : 'media'}, ${asset.path}, ${asset.name ?? null},
        ${asset.type ?? null}, ${asset.artifactId ?? null}, ${getCloudDriveNodeId(asset) ?? null},
        ${JSON.stringify(asset)}, ${nowMs}, ${nowMs}
      )
    `);
  });
}

export function createSessionAssetRepository(
  options: SessionAssetRepositoryOptions,
): SessionAssetRepository {
  return new DrizzleSessionAssetRepository(options);
}

class DrizzleSessionAssetRepository implements SessionAssetRepository {
  constructor(private readonly options: SessionAssetRepositoryOptions) {}

  async getIndexState(sessionId: string): Promise<SessionAssetIndexState | undefined> {
    const row = this.options.db.get<SessionAssetIndexState>(
      sql`SELECT ${INDEX_STATE_COLUMNS} FROM local_runtime_session_asset_index_state WHERE session_id = ${sessionId} LIMIT 1`,
    );
    return row ?? undefined;
  }

  async rebuild(sessionId: string, nowMs: number): Promise<SessionAssetIndexState> {
    return this.options.db.transaction((tx) => {
      tx.run(sql`DELETE FROM local_runtime_session_assets WHERE session_id = ${sessionId}`);
      const rows = tx.all<MessageStorageRow>(
        sql`SELECT ${MESSAGE_COLUMNS} FROM local_runtime_message_rows
          WHERE session_id = ${sessionId} ORDER BY id ASC`,
      );
      for (const row of rows) {
        const message = normalizedFromRow(row);
        replaceMessageAssets(tx, sessionId, message, nowMs);
      }
      const state: SessionAssetIndexState = {
        sessionId,
        indexVersion: SESSION_ASSET_INDEX_VERSION,
        indexedThroughMessageRowId: rows.at(-1)?.id ?? 0,
        indexedAtMs: nowMs,
        status: 'ready',
        errorJson: null,
      };
      tx.run(sql`
        INSERT INTO local_runtime_session_asset_index_state
          (session_id, index_version, indexed_through_message_row_id, indexed_at_ms, status, error_json)
        VALUES (
          ${state.sessionId}, ${state.indexVersion}, ${state.indexedThroughMessageRowId},
          ${state.indexedAtMs}, ${state.status}, ${state.errorJson}
        )
        ON CONFLICT (session_id) DO UPDATE SET
          index_version = excluded.index_version,
          indexed_through_message_row_id = excluded.indexed_through_message_row_id,
          indexed_at_ms = excluded.indexed_at_ms,
          status = excluded.status,
          error_json = excluded.error_json
      `);
      return state;
    });
  }

  async listPage(options: SessionAssetPageOptions): Promise<SessionAssetPage> {
    const limit = normalizeLimit(options.limit);
    const cursor = decodeAssetCursor(options.cursor, options.sessionId);
    const all = this.options.db.all<SessionAssetRow>(
      sql`
        SELECT ${ASSET_COLUMNS}
        FROM local_runtime_session_assets
        WHERE session_id = ${options.sessionId}
          AND NOT EXISTS (
            SELECT 1 FROM local_runtime_session_assets AS newer_asset
            WHERE newer_asset.session_id = local_runtime_session_assets.session_id
              AND newer_asset.asset_key = local_runtime_session_assets.asset_key
              AND (
                newer_asset.message_created_at_ms > local_runtime_session_assets.message_created_at_ms
                OR (
                  newer_asset.message_created_at_ms = local_runtime_session_assets.message_created_at_ms
                  AND newer_asset.id > local_runtime_session_assets.id
                )
              )
            LIMIT 1
          )
          ${
            cursor
              ? sql`AND (
                  message_created_at_ms < ${cursor.messageCreatedAtMs}
                  OR (
                    message_created_at_ms = ${cursor.messageCreatedAtMs}
                    AND id < ${cursor.id}
                  )
                )`
              : sql.literal('')
          }
        ORDER BY message_created_at_ms DESC, id DESC
        LIMIT ${limit + 1}
      `,
    );
    const hasMore = all.length > limit;
    const rows = all.slice(0, limit);
    const keys = rows.map((row) => row.assetKey);
    const firstDeliveries = keys.length
      ? this.options.db.all<{ key: string; at: number }>(
          sql`
            SELECT asset_key AS key, MIN(message_created_at_ms) AS at
            FROM local_runtime_session_assets
            WHERE session_id = ${options.sessionId}
              AND ${sql.in('asset_key', keys)}
            GROUP BY asset_key
          `,
        )
      : [];
    const firstByKey = new Map(firstDeliveries.map(({ key, at }) => [key, at]));
    const assets = rows.map((row) => ({
      ...assetRecord(row),
      firstDeliveredAtMs: firstByKey.get(row.assetKey) ?? row.messageCreatedAtMs,
    }));
    return {
      assets,
      hasMore,
      ...(hasMore && rows.at(-1)
        ? { nextCursor: encodeAssetCursor(rows.at(-1) as typeof sessionAssets.$inferSelect) }
        : {}),
    };
  }

  async copyForMessagePrefix(input: SessionAssetCopyInput) {
    const targetRoot =
      input.mode === 'workspace-copy'
        ? await this.requireOwnedWorkspaceRoot(input.targetSessionId, input.targetWorkspaceDir)
        : undefined;
    const sourceRows = input.messageIds.flatMap((messageId) =>
      this.options.db.all<SessionAssetRow>(
        sql`SELECT ${ASSET_COLUMNS} FROM local_runtime_session_assets
          WHERE session_id = ${input.sourceSessionId} AND msg_id = ${messageId}`,
      ),
    );
    const existingTargetOwnership = new Set(
      this.options.db
        .all<SessionAssetRow>(
          sql`SELECT ${ASSET_COLUMNS} FROM local_runtime_session_assets WHERE session_id = ${input.targetSessionId}`,
        )
        .map((row) => assetOwnershipKey(row.messageId, row.assetKey, row.path)),
    );
    const copiedFiles = new Set<string>();
    try {
      const values = [] as Array<typeof sessionAssets.$inferInsert>;
      const outcomes: ForkAssetProjection[] = [];
      for (const row of sourceRows) {
        const path = row.path;
        const copy =
          input.mode === 'records-only'
            ? { path }
            : await copyAssetPathBestEffort(
                row,
                {
                  sourceRoot: input.sourceWorkspaceDir,
                  targetRoot,
                },
                existingTargetOwnership,
              );
        outcomes.push({
          messageId: row.messageId,
          assetKey: row.assetKey,
          ...(copy ? { targetPath: copy.path } : {}),
        });
        if (!copy) continue;
        if ('copiedPath' in copy && copy.copiedPath) copiedFiles.add(copy.copiedPath);
        values.push({
          ...row,
          id: undefined,
          sessionId: input.targetSessionId,
          path: copy.path,
          dataJson: rewriteAssetPath(row.dataJson, path, copy.path),
        });
      }
      this.options.db.transaction(
        (tx) => {
          if (input.messageIds.length > 0) {
            tx.run(
              sql`DELETE FROM local_runtime_session_assets
                WHERE session_id = ${input.targetSessionId}
                  AND ${sql.in('msg_id', [...input.messageIds])}`,
            );
          }
          for (const value of values) insertAssetRow(tx, value);
          reconcileForkDisplayAssets(tx, input.targetSessionId, outcomes);
          markAssetIndexCurrent(tx, input.targetSessionId, Date.now());
        },
        { behavior: 'immediate' },
      );
      return {
        mode: input.mode,
        ...(targetRoot ? { targetRoot } : {}),
        copiedPaths: [...copiedFiles],
      };
    } catch (error) {
      for (const file of copiedFiles) await removeFile(file);
      await this.deleteSession(input.targetSessionId);
      throw error;
    }
  }

  async probeCopy(input: {
    sessionId: string;
    mode?: 'records-only' | 'workspace-copy';
    targetRoot?: string;
    copiedPaths: readonly string[];
  }): Promise<boolean> {
    const expected = new Set(input.copiedPaths);
    if (expected.size !== input.copiedPaths.length) return false;
    const rows = this.options.db.all<SessionAssetRow>(
      sql`SELECT ${ASSET_COLUMNS} FROM local_runtime_session_assets WHERE session_id = ${input.sessionId}`,
    );
    if (input.mode === 'records-only') {
      return !input.targetRoot && expected.size === 0 && probeRecordOnlyAssetRows(rows);
    }
    const ownedRoot = await this.ownedAssetRoot(input.sessionId, input.targetRoot, input.mode);
    if (expected.size > 0 && !ownedRoot) return false;
    if (!pathsBelongToRoot(expected, ownedRoot)) return false;
    return input.mode === 'workspace-copy'
      ? probeWorkspaceAssetRows(rows, expected, ownedRoot)
      : probeLegacyAssetRows(rows, expected);
  }

  async compensateCopy(input: {
    sessionId: string;
    mode?: 'records-only' | 'workspace-copy';
    copiedPaths?: readonly string[];
    targetRoot?: string;
  }): Promise<void> {
    this.options.db.transaction((tx) => {
      removeForkDisplayAssets(tx, input.sessionId);
      tx.run(sql`DELETE FROM local_runtime_session_assets WHERE session_id = ${input.sessionId}`);
      markAssetIndexCurrent(tx, input.sessionId, Date.now());
    });
    if (input.mode === 'records-only') return;
    const ownedRoot = await this.ownedAssetRoot(input.sessionId, input.targetRoot, input.mode);
    const copiedPaths = new Set(input.copiedPaths ?? []);
    if (ownedRoot && pathsBelongToRoot(copiedPaths, ownedRoot)) {
      for (const path of copiedPaths) await removeFile(path);
      if (input.mode === undefined) await removeEmptyDirectory(ownedRoot);
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.options.db.transaction((tx) => {
      tx.run(sql`DELETE FROM local_runtime_session_assets WHERE session_id = ${sessionId}`);
      tx.run(
        sql`DELETE FROM local_runtime_session_asset_index_state WHERE session_id = ${sessionId}`,
      );
    });
  }

  private async ownedAssetRoot(
    sessionId: string,
    claimedRoot: string | undefined,
    mode: 'records-only' | 'workspace-copy' | undefined,
  ): Promise<string | undefined> {
    const expectedRoot =
      mode === 'workspace-copy'
        ? await this.options.resolveSessionWorkspaceRoot?.(sessionId)
        : this.options.resolveLegacySessionAssetRoot?.(sessionId);
    if (!expectedRoot) return undefined;
    if (claimedRoot && resolve(claimedRoot) !== resolve(expectedRoot)) return undefined;
    return expectedRoot;
  }

  private async requireOwnedWorkspaceRoot(sessionId: string, claimedRoot: string): Promise<string> {
    const expectedRoot = await this.options.resolveSessionWorkspaceRoot?.(sessionId);
    if (!expectedRoot || resolve(claimedRoot) !== resolve(expectedRoot)) {
      throw new Error('Fork asset target does not match the child Session workspace');
    }
    return expectedRoot;
  }
}

type SessionAssetRow = typeof sessionAssets.$inferSelect;

function insertAssetRow(db: AppDb, value: typeof sessionAssets.$inferInsert): void {
  db.run(sql`
    INSERT INTO local_runtime_session_assets
      (session_id, msg_id, role, message_created_at_ms, asset_index, asset_key, source_tag, path, name, asset_type, artifact_id, drive_node_id, data_json, created_at_ms, updated_at_ms)
    VALUES (
      ${value.sessionId ?? null}, ${value.messageId ?? null}, ${value.role ?? null},
      ${value.messageCreatedAtMs ?? null}, ${value.assetIndex ?? null}, ${value.assetKey ?? null},
      ${value.sourceTag ?? null}, ${value.path ?? null}, ${value.name ?? null},
      ${value.assetType ?? null}, ${value.artifactId ?? null}, ${value.driveNodeId ?? null},
      ${value.dataJson ?? null}, ${value.createdAtMs ?? null}, ${value.updatedAtMs ?? null}
    )
    ON CONFLICT DO NOTHING
  `);
}

async function copyAssetPathBestEffort(
  row: SessionAssetRow,
  roots: { readonly sourceRoot?: string; readonly targetRoot?: string },
  existingTargetOwnership: ReadonlySet<string>,
): Promise<{ readonly path: string; readonly copiedPath?: string } | undefined> {
  try {
    return await copyAssetPath(row, roots, existingTargetOwnership);
  } catch {
    return undefined;
  }
}

async function copyAssetPath(
  row: SessionAssetRow,
  roots: { readonly sourceRoot?: string; readonly targetRoot?: string },
  existingTargetOwnership: ReadonlySet<string>,
): Promise<{ readonly path: string; readonly copiedPath?: string }> {
  const path = row.path.trim();
  if (!isLocalAssetPath(path)) return { path };
  if (!roots.sourceRoot || !roots.targetRoot) {
    throw new Error('Session asset filesystem roots are unavailable');
  }
  const sourcePath = resolveContainedPath(roots.sourceRoot, path);
  const targetPath = resolveContainedPath(
    roots.targetRoot,
    relative(resolve(roots.sourceRoot), sourcePath),
  );
  if (await isExistingRegularAsset(targetPath)) {
    return existingTargetOwnership.has(assetOwnershipKey(row.messageId, row.assetKey, targetPath))
      ? { path: targetPath, copiedPath: targetPath }
      : { path: targetPath };
  }
  try {
    await copyRegularAsset(sourcePath, targetPath);
  } catch (error) {
    await removeFile(targetPath);
    throw error;
  }
  return { path: targetPath, copiedPath: targetPath };
}

function pathsBelongToRoot(paths: ReadonlySet<string>, targetRoot: string | undefined): boolean {
  if (!targetRoot) return true;
  const root = resolve(targetRoot);
  return [...paths].every((path) => isContainedRelativePath(relative(root, resolve(path))));
}

function isContainedRelativePath(relativePath: string): boolean {
  return !relativePath.startsWith(`..${sep}`) && relativePath !== '..' && !isAbsolute(relativePath);
}

function probeRecordOnlyAssetRows(rows: readonly SessionAssetRow[]): boolean {
  return rows.every((row) => hasPersistedAssetPath(row.dataJson, row.path));
}

async function probeWorkspaceAssetRows(
  rows: readonly SessionAssetRow[],
  expectedCopiedPaths: ReadonlySet<string>,
  targetRoot: string | undefined,
): Promise<boolean> {
  if (!targetRoot) return rows.every((row) => !isLocalAssetPath(row.path));
  const projected = new Set<string>();
  for (const row of rows) {
    if (!isLocalAssetPath(row.path)) continue;
    projected.add(row.path);
    if (!pathsBelongToRoot(new Set([row.path]), targetRoot)) return false;
    if (!(await isRegularAsset(row.path))) return false;
    if (!hasPersistedAssetPath(row.dataJson, row.path)) return false;
  }
  return [...expectedCopiedPaths].every((path) => projected.has(path));
}

async function probeLegacyAssetRows(
  rows: readonly SessionAssetRow[],
  expected: ReadonlySet<string>,
): Promise<boolean> {
  const projected = new Set<string>();
  for (const row of rows) {
    if (!isLocalAssetPath(row.path)) continue;
    projected.add(row.path);
    if (!expected.has(row.path)) return false;
    if (!(await isRegularAsset(row.path))) return false;
    if (!hasPersistedAssetPath(row.dataJson, row.path)) return false;
  }
  return projected.size === expected.size && [...expected].every((path) => projected.has(path));
}

async function isRegularAsset(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

async function isExistingRegularAsset(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error('Fork asset target must be a regular file');
    }
    return true;
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') return false;
    throw error;
  }
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function hasPersistedAssetPath(dataJson: string, expectedPath: string): boolean {
  try {
    const data: unknown = JSON.parse(dataJson);
    return isRecord(data) && data.path === expectedPath;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function removeFile(path: string): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch {
    // Compensation is best effort and followed by operation ownership probes.
  }
}

async function removeEmptyDirectory(path: string): Promise<void> {
  try {
    await rmdir(path);
  } catch {
    // A non-empty or already removed operation-owned directory needs no further action.
  }
}

function normalizedFromRow(row: MessageStorageRow): NormalizedDisplayMessage {
  decodeDisplayMessage(row);
  return {
    msgId: row.messageId,
    role: row.role,
    turnId: row.turnId,
    source: row.source,
    sourceContextJson: row.sourceContextJson,
    createdAtMs: row.createdAtMs,
    dataJson: row.dataJson,
  };
}

function assetRecord(row: typeof sessionAssets.$inferSelect): SessionAssetRecord {
  return {
    id: row.id,
    sessionId: row.sessionId,
    messageId: row.messageId,
    messageCreatedAtMs: row.messageCreatedAtMs,
    assetKey: row.assetKey,
    sourceTag: row.sourceTag,
    path: row.path,
    name: row.name,
    assetType: row.assetType,
    dataJson: row.dataJson,
  };
}

function isLocalAssetPath(path: string): boolean {
  return (
    path.length > 0 &&
    !/^https?:\/\//iu.test(path) &&
    !/^data:/iu.test(path) &&
    !path.startsWith('drive://')
  );
}

function resolveContainedPath(root: string, assetPath: string): string {
  const candidate = resolve(isAbsolute(assetPath) ? assetPath : join(root, assetPath));
  const base = resolve(root);
  const rel = relative(base, candidate);
  if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) {
    throw new Error('Session asset path escapes the owned root');
  }
  return candidate;
}

async function copyRegularAsset(sourcePath: string, targetPath: string): Promise<void> {
  const sourceInfo = await lstat(sourcePath);
  if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink())
    throw new Error('Session asset must be a regular file');
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
  await copyFile(sourcePath, targetPath);
}

function rewriteAssetPath(dataJson: string, sourcePath: string, targetPath: string): string {
  try {
    const value: unknown = JSON.parse(dataJson);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return dataJson;
    const copy = { ...value } as Record<string, unknown>;
    if (copy.path === sourcePath) copy.path = targetPath;
    return JSON.stringify(copy);
  } catch {
    return dataJson;
  }
}

function assetOwnershipKey(messageId: string, key: string, path: string): string {
  return `${messageId}\0${key}\0${path}`;
}

function messageContent(raw: string): string {
  const parsed: unknown = JSON.parse(raw);
  return typeof parsed === 'object' &&
    parsed !== null &&
    'msg_content' in parsed &&
    typeof parsed.msg_content === 'string'
    ? parsed.msg_content
    : '';
}

function normalizeLimit(value: number | undefined): number {
  return value && value > 0 ? Math.min(Math.floor(value), 200) : 50;
}

function assetKey(asset: {
  readonly path: string;
  readonly driveNodeId?: string;
  readonly artifactId?: string;
}): string {
  return asset.path.trim() || asset.driveNodeId?.trim() || asset.artifactId?.trim() || '';
}
