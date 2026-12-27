import type { AppDb } from '../../../../infra/db/client.js';
import type { sessions } from '../../../../infra/db/schema/sessions.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { SESSION_ASSET_INDEX_VERSION } from '../index-policy.js';
import { assignedByBunnyCondition } from '../../assignment-tasks/repo/assigned-by-bunny.js';

export const ARTIFACT_EXTENSIONS = {
  document: ['md', 'txt', 'pdf', 'doc', 'docx', 'ppt', 'pptx', 'rtf'],
  webpage: ['html', 'htm'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'],
  spreadsheet: ['csv', 'tsv', 'xls', 'xlsx'],
} as const;
export type ArtifactCategory = keyof typeof ARTIFACT_EXTENSIONS | 'other';
export interface ArtifactQuery {
  limit: number;
  spaceId?: string;
  /**
   * Narrows the page to one Session's deliveries. Imported files belong to no
   * Session, so a session-scoped page lists deliveries only.
   */
  sessionId?: string;
  /**
   * Where the previous page ended. `index` is the declaration position inside its message;
   * cursors issued before it existed carry none and keep the old key order inside one time.
   */
  before?: { time: number; session: string; key: string; index?: number };
}
type SessionSourceRow = typeof sessions.$inferSelect;
const SESSION_COLUMNS = sql`session_id AS sessionId, record_json AS recordJson, updated_at_ms AS updatedAtMs, columnar_version AS columnarVersion, agent_name AS agentName, runtime, session_type AS sessionType, status, archived, visibility, session_kind AS sessionKind, purpose, purpose_kind AS purposeKind, origin_cron_id AS originCronId, parent_session_id AS parentSessionId, workspace_dir AS workspaceDir, project_workspace_dir AS projectWorkspaceDir, is_default_workspace AS isDefaultWorkspace, title, created_at_ms AS createdAtMs, error_message AS errorMessage, error_code AS errorCode, extra_data_json AS extraDataJson, project_id AS projectId, history_relative_dir AS historyRelativeDir`;
const localPath = sql`replace(sa.path, char(92), '/')`;
const name = sql`coalesce(nullif(trim(sa.name), ''), substr(${localPath}, length(rtrim(${localPath}, replace(${localPath}, '/', ''))) + 1))`;
const category = sql`case ${sql.join(
  ' ',
  false,
)(
  Object.entries(ARTIFACT_EXTENSIONS).map(
    ([kind, extensions]) =>
      sql`when ${sql.or(
        extensions.map((ext) => sql`lower(sa.path) like ${`%.${ext}`}`),
      )} then ${kind}`,
  ),
)} else 'other' end`;
/**
 * Sessions whose task Bunny assigned. Tasks live in the Bunny store, a different SQLite file, so
 * callers read the ids there and hand them over, like {@link SpaceLinks}.
 */
type BunnyAssignedSessions = readonly string[];
/**
 * Agents whose root conversation delivers into the library: those roots stay listed although
 * hidden, and their files count as external delivery. The library's owner registers them.
 */
export type LibraryRootAgents = readonly string[];
/** Which sessions the catalog lists; both lists are handed over by the library's caller. */
export interface CatalogVisibility {
  readonly assigned: BunnyAssignedSessions;
  readonly rootAgents: LibraryRootAgents;
}
function libraryRootAgentCondition(rootAgents: LibraryRootAgents): SqlFragment {
  return sql`local_runtime_sessions.agent_name in (select value from json_each(${JSON.stringify(rootAgents)}))`;
}
function visibleSessions({ assigned, rootAgents }: CatalogVisibility): SqlFragment {
  return sql`(
    local_runtime_sessions.columnar_version = 3
    AND coalesce(local_runtime_sessions.purpose, '') <> 'bunny-initialized'
    AND (
      local_runtime_sessions.visibility <> 'hidden'
      OR ${assignedByBunnyCondition(assigned)}
      OR (
        ${libraryRootAgentCondition(rootAgents)}
        AND local_runtime_sessions.session_type = 'root'
        AND local_runtime_sessions.runtime = 'pi-agent'
      )
    )
    AND ${sql.in('local_runtime_sessions.session_kind', ['conversation', 'task', 'cron'])}
    AND NOT EXISTS (
      SELECT 1 FROM local_runtime_session_sidechats AS side_chat
      WHERE side_chat.side_session_id = local_runtime_sessions.session_id
    )
  )`;
}
export function findArtifactSourceSession(
  db: AppDb,
  visibility: CatalogVisibility,
  sessionId: string,
): SessionSourceRow | undefined {
  return db.get<SessionSourceRow>(
    sql`SELECT ${SESSION_COLUMNS} FROM local_runtime_sessions
      WHERE local_runtime_sessions.session_id = ${sessionId}
        AND ${visibleSessions(visibility)}
      LIMIT 1`,
  );
}
function latestAssets(visibility: CatalogVisibility): SqlFragment {
  return sql`(
    ${visibleSessions(visibility)}
    AND NOT EXISTS (
      SELECT 1 FROM local_runtime_session_assets AS newer_asset
      WHERE newer_asset.session_id = sa.session_id
        AND newer_asset.asset_key = sa.asset_key
        AND (
          newer_asset.message_created_at_ms > sa.message_created_at_ms
          OR (
            newer_asset.message_created_at_ms = sa.message_created_at_ms
            AND newer_asset.id > sa.id
          )
        )
    )
  )`;
}
/**
 * Session → space links. They live in the Bunny store, a different SQLite file, so callers read
 * them there and hand them over; the catalog query matches them with `json_each` instead of a
 * join. No transaction spans both databases.
 */
type SpaceLinks = ReadonlyMap<string, string>;

/** One catalog entry: a session delivery or a file the user imported into a space. */
export interface ArtifactCatalogRow {
  readonly assetKey: string;
  readonly name: string;
  readonly category: ArtifactCategory;
  readonly path: string;
  /** Empty for an imported file, which belongs to no session. */
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly sessionArchived: number;
  readonly workspaceDir: string | null;
  readonly messageId: string;
  readonly deliveredAtMs: number;
  readonly spaceId: string | null;
  readonly updatedAtMs: number;
  readonly origin: string;
  readonly sourceAvailable: number;
  readonly externalDelivery: number;
  /** Position in its message's declarations; 0 for an imported file. */
  readonly assetIndex: number;
  /** The delivered item as indexed, with its declared role; null for an imported file. */
  readonly dataJson: string | null;
}

/**
 * Files the user imported into a space. They live in the Bunny store, so the library reads them
 * there; the catalog orders them with the session deliveries it reads here.
 */
export interface ImportedArtifacts {
  /** A page in catalog order (newest first, then asset key), at most `limit + 1` rows. */
  page(input: ArtifactQuery): readonly ArtifactCatalogRow[];
  find(assetKey: string): ArtifactCatalogRow | undefined;
  countsBySpace(): readonly { readonly spaceId: string | null; readonly count: number }[];
}

/** What catalog queries need from the Bunny store, read there before each query. */
export interface BunnyCatalogFacts extends CatalogVisibility {
  readonly links: SpaceLinks;
  readonly imports: ImportedArtifacts;
  /**
   * The space the library's own root chats deliver into, which are never linked to one: the
   * space older versions created as Bunny's default, while it still exists. Absent otherwise.
   */
  readonly rootSpaceId?: string;
}

function linksJson(links: SpaceLinks): string {
  return JSON.stringify(Object.fromEntries(links));
}

/**
 * Which deliveries a query reads. It only narrows the sessions scanned; callers still filter the
 * derived columns, so a scope never changes the result, only how much the query reads.
 */
interface DeliveryScope {
  readonly spaceId?: string;
  readonly sessionId?: string;
}

/**
 * Sessions whose deliveries can land in `spaceId`, or undefined when every session can. Only the
 * root space also takes the library's own unlinked root chats; any other space takes exactly the
 * sessions linked to it.
 */
function spaceSessions(
  links: SpaceLinks,
  rootSpaceId: string | undefined,
  spaceId: string,
): string[] | undefined {
  if (spaceId === rootSpaceId) return undefined;
  return [...links].filter(([, linked]) => linked === spaceId).map(([sessionId]) => sessionId);
}

function deliveryScopeCondition(
  { links, rootSpaceId }: BunnyCatalogFacts,
  scope: DeliveryScope,
): SqlFragment {
  const inSpace = scope.spaceId ? spaceSessions(links, rootSpaceId, scope.spaceId) : undefined;
  const conditions: SqlFragment[] = [];
  if (scope.sessionId) conditions.push(sql`sa.session_id = ${scope.sessionId}`);
  if (inSpace)
    conditions.push(
      sql`sa.session_id in (select value from json_each(${JSON.stringify(inSpace)}))`,
    );
  return conditions.length ? sql.and(conditions) : sql`1=1`;
}

/** Whether a session is one of the library's own root chats, which deliver to `rootSpaceId`. */
function libraryRootCondition(rootAgents: LibraryRootAgents): SqlFragment {
  return sql`(${libraryRootAgentCondition(rootAgents)} AND local_runtime_sessions.session_type = 'root' AND local_runtime_sessions.runtime = 'pi-agent')`;
}

function linkedSpaceExpression({
  links,
  rootSpaceId,
  ...visibility
}: BunnyCatalogFacts): SqlFragment {
  const linked = sql`(select value from json_each(${linksJson(links)}) where key = sa.session_id)`;
  // The library's own root chats are never linked to a space: their deliveries go to
  // `rootSpaceId` when there is one, else to none.
  return rootSpaceId === undefined
    ? linked
    : sql`coalesce(${linked}, case when ${libraryRootCondition(
        visibility.rootAgents,
      )} then ${rootSpaceId} end)`;
}

function externalDeliveryCondition({ assigned, rootAgents }: CatalogVisibility): SqlFragment {
  return sql`case when ${libraryRootAgentCondition(rootAgents)} and local_runtime_sessions.session_type = 'root' or ${assignedByBunnyCondition(assigned)} then 1 else 0 end`;
}

function catalogColumns(facts: BunnyCatalogFacts): SqlFragment {
  return sql`sa.asset_key AS assetKey,
    ${name} AS name,
    ${category} AS category,
    sa.path AS path,
    sa.session_id AS sessionId,
    local_runtime_sessions.title AS sessionTitle,
    local_runtime_sessions.archived AS sessionArchived,
    local_runtime_sessions.workspace_dir AS workspaceDir,
    sa.msg_id AS messageId,
    sa.asset_index AS assetIndex,
    sa.data_json AS dataJson,
    sa.message_created_at_ms AS deliveredAtMs,
    ${linkedSpaceExpression(facts)} AS spaceId,
    sa.message_created_at_ms AS updatedAtMs,
    'session' AS origin,
    1 AS sourceAvailable,
    ${externalDeliveryCondition(facts)} AS externalDelivery`;
}

/** Session deliveries, the latest occurrence of each asset of each listed session. */
function sessionDeliveriesSelect(
  facts: BunnyCatalogFacts,
  scope: DeliveryScope,
  extraWhere: SqlFragment | undefined,
  tail: SqlFragment,
): SqlFragment {
  const where = [deliveryScopeCondition(facts, scope), latestAssets(facts)];
  if (extraWhere) where.push(extraWhere);
  return sql`
    SELECT ${catalogColumns(facts)}
    FROM local_runtime_session_assets AS sa
    INNER JOIN local_runtime_sessions ON local_runtime_sessions.session_id = sa.session_id
    WHERE ${sql.and(where)}
    ${tail}
  `;
}

/** An imported file has no session: its ID pairs an empty session ID with its asset key. */
export function findArtifactCatalogRow(
  db: AppDb,
  facts: BunnyCatalogFacts,
  sessionId: string,
  assetKey: string,
): ArtifactCatalogRow | undefined {
  if (sessionId === '') return facts.imports.find(assetKey);
  return db.get<ArtifactCatalogRow>(
    sessionDeliveriesSelect(
      facts,
      { sessionId },
      sql`sa.session_id = ${sessionId} AND sa.asset_key = ${assetKey}`,
      sql`LIMIT 1`,
    ),
  );
}
/**
 * One page, newest first: delivery time, then session ID, both descending, then the order the
 * message declared its files in, then asset key descending. The
 * session deliveries and the imported files are each read in that order and merged; an imported
 * file's empty session ID puts it after the deliveries of the same time.
 */
export function queryArtifactCatalog(
  db: AppDb,
  facts: BunnyCatalogFacts,
  input: ArtifactQuery,
): ArtifactCatalogRow[] {
  const deliveries = querySessionDeliveries(db, facts, input);
  // An imported file belongs to no Session, so a session-scoped page lists deliveries only.
  const imports = input.sessionId ? [] : facts.imports.page(input);
  return mergeCatalogPage(deliveries, imports, input.limit);
}

/** Deliveries of the queried scope, in catalog order, at most `limit + 1` rows. */
function querySessionDeliveries(
  db: AppDb,
  facts: BunnyCatalogFacts,
  input: ArtifactQuery,
): ArtifactCatalogRow[] {
  const before = input.before;
  const conditions: SqlFragment[] = [];
  if (input.spaceId)
    conditions.push(sql`(${linkedSpaceExpression(facts)}) = ${input.spaceId}`);
  if (input.sessionId) conditions.push(sql`sa.session_id = ${input.sessionId}`);
  if (before) {
    const afterInSession =
      before.index === undefined
        ? sql`sa.asset_key < ${before.key}`
        : sql`(sa.asset_index > ${before.index} OR (sa.asset_index = ${before.index} AND sa.asset_key < ${before.key}))`;
    conditions.push(sql`(
      sa.message_created_at_ms < ${before.time}
      OR (
        sa.message_created_at_ms = ${before.time}
        AND (
          sa.session_id < ${before.session}
          OR (sa.session_id = ${before.session} AND ${afterInSession})
        )
      )
    )`);
  }
  return db.all<ArtifactCatalogRow>(
    sessionDeliveriesSelect(
      facts,
      input,
      conditions.length ? sql.and(conditions) : undefined,
      sql`ORDER BY sa.message_created_at_ms DESC, sa.session_id DESC, sa.asset_index ASC, sa.asset_key DESC LIMIT ${input.limit + 1}`,
    ),
  );
}

/** Interleaves two ordered runs into one page; equal times put the delivery first. */
function mergeCatalogPage(
  deliveries: readonly ArtifactCatalogRow[],
  imports: readonly ArtifactCatalogRow[],
  limit: number,
): ArtifactCatalogRow[] {
  const page: ArtifactCatalogRow[] = [];
  let delivery = 0;
  let imported = 0;
  while (page.length < limit + 1) {
    const next = deliveries[delivery];
    const file = imports[imported];
    if (!next && !file) break;
    if (next && (!file || next.deliveredAtMs >= file.deliveredAtMs)) {
      page.push(next);
      delivery += 1;
    } else if (file) {
      page.push(file);
      imported += 1;
    }
  }
  return page;
}

/**
 * Delivery counts per space. Counted per session and mapped to spaces here, the same mapping
 * {@link sessionDeliveries} derives per row, so the query never matches the links per asset.
 */
export function spaceArtifactCounts(
  db: AppDb,
  facts: BunnyCatalogFacts,
): { spaceId: string | null; count: number }[] {
  const { links, rootSpaceId, ...visibility } = facts;
  const counts = new Map<string | null, number>();
  const add = (row: { readonly spaceId: string | null; readonly count: number }) =>
    counts.set(row.spaceId, (counts.get(row.spaceId) ?? 0) + row.count);
  db.all<{ sessionId: string; libraryRoot: number; count: number }>(
    sql`
      SELECT sa.session_id AS sessionId,
        max(case when ${libraryRootCondition(visibility.rootAgents)} then 1 else 0 end) AS libraryRoot,
        COUNT(*) AS count
      FROM local_runtime_session_assets AS sa
      INNER JOIN local_runtime_sessions ON local_runtime_sessions.session_id = sa.session_id
      WHERE ${latestAssets(visibility)}
      GROUP BY sa.session_id
    `,
  ).forEach((row) =>
    add({
      spaceId:
        links.get(row.sessionId) ??
        (rootSpaceId !== undefined && row.libraryRoot ? rootSpaceId : null),
      count: row.count,
    }),
  );
  facts.imports.countsBySpace().forEach(add);
  return [...counts].map(([spaceId, total]) => ({ spaceId, count: total }));
}
/**
 * Source chats of a space: the sessions of its artifacts, plus the sessions linked to it in the
 * Bunny store (`linked`). A linked session that is gone or hidden stays listed as unavailable.
 */
export function spaceSourceSessions(
  db: AppDb,
  spaceId: string,
  input: BunnyCatalogFacts & { readonly linked: readonly string[] },
) {
  const sources = db.all<{
    id: string;
    title: string | null;
    workspaceDir: string | null;
    available: number;
  }>(
    sql`
      SELECT sa.session_id AS id,
        local_runtime_sessions.title AS title,
        local_runtime_sessions.workspace_dir AS workspaceDir,
        1 AS available
      FROM local_runtime_session_assets AS sa
      INNER JOIN local_runtime_sessions ON local_runtime_sessions.session_id = sa.session_id
      WHERE ${sql.and([
        deliveryScopeCondition(input, { spaceId }),
        latestAssets(input),
        sql`(${linkedSpaceExpression(input)}) = ${spaceId}`,
        sql`sa.session_id <> ''`,
      ])}
      GROUP BY sa.session_id
    `,
  );
  const found = new Map(
    (input.linked.length === 0
      ? []
      : db.all<{ id: string; title: string | null; workspaceDir: string | null }>(
          sql`
            SELECT local_runtime_sessions.session_id AS id,
              local_runtime_sessions.title AS title,
              local_runtime_sessions.workspace_dir AS workspaceDir
            FROM local_runtime_sessions
            WHERE local_runtime_sessions.session_id in (select value from json_each(${JSON.stringify(input.linked)}))
              AND ${visibleSessions(input)}
          `,
        )
    ).map((row) => [row.id, row] as const),
  );
  const linked = input.linked.map((id) => {
    const row = found.get(id);
    return {
      id,
      title: row?.title ?? null,
      workspaceDir: row?.workspaceDir ?? null,
      available: row ? id : null,
    };
  });
  return [
    ...new Map(
      [
        ...sources.map((row) => ({ ...row, available: Boolean(row.available) })),
        ...linked.map((row) => ({ ...row, available: Boolean(row.available) })),
      ].map((row) => [
        row.id,
        { ...row, title: row.title ?? '', workspaceDir: row.workspaceDir ?? '' },
      ]),
    ).values(),
  ];
}

export function pendingArtifactSessions(db: AppDb, visibility: CatalogVisibility): string[] {
  return db
    .all<{ sessionId: string }>(
      sql`
        SELECT local_runtime_sessions.session_id AS sessionId
        FROM local_runtime_sessions
        LEFT JOIN local_runtime_session_asset_index_state AS index_state
          ON index_state.session_id = local_runtime_sessions.session_id
        WHERE ${visibleSessions(visibility)}
          AND (
            index_state.session_id IS NULL
            OR index_state.status <> 'ready'
            OR index_state.index_version <> ${SESSION_ASSET_INDEX_VERSION}
            OR EXISTS (
              SELECT 1 FROM local_runtime_message_rows AS message_row
              WHERE message_row.session_id = local_runtime_sessions.session_id
                AND message_row.id > index_state.indexed_through_message_row_id
            )
          )
        ORDER BY local_runtime_sessions.updated_at_ms DESC
      `,
    )
    .map((row) => row.sessionId);
}
