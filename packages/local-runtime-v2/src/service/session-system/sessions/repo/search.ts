import { createHash } from 'node:crypto';

import type { AppDb } from '../../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import {
  latestMessageMatch,
  messageSnippet,
  sessionHasMessageMatch,
} from '../../messages/repo/search-match.js';
import { isPrimarySessionAgentName, PRIMARY_SESSION_AGENT_NAMES } from '../agent-name.js';
import { normalizeAbsolutePath } from '../../shared/path-normalization.js';
import { sessionInVisibleProject } from '../../shared/project-removal.js';
import type { SessionRecord, SessionSearchMessageMatch } from './contract.js';
import { recencyCursorPredicate, recencyOrder, type RecencyCursor } from './pagination.js';

/** 决定哪些 Session 参与搜索的条件，标题和内容两段共用。 */
interface SessionSearchScope {
  readonly agentName?: string;
  readonly workspaceDirs?: readonly string[];
  readonly projectKeys?: readonly string[];
  readonly includeArchived?: boolean;
}

interface SessionSearchOptions extends SessionSearchScope {
  readonly keyword: string;
  readonly limit: number;
  readonly cursor?: string;
}

export interface SessionSearchIdPage {
  readonly sessionIds: readonly string[];
  readonly hasMore: boolean;
  readonly nextCursor?: string;
  readonly messageMatches?: readonly SessionSearchMessageMatch[];
}

/**
 * 标题匹配和之后的内容匹配都按 Session 列表的最近更新顺序翻页，`after` 是本页最后一个 Session
 * 的位置。内容游标没有位置表示标题匹配正好占满上一页，内容匹配从头开始。
 */
interface SessionSearchCursor {
  readonly kind: 'title' | 'content';
  readonly after?: RecencyCursor;
}

interface RecencyRow {
  readonly sessionId: string;
  readonly updatedAtMs: number;
  readonly createdAtMs: number | null;
}

export function writeSessionSearchDocument(db: AppDb, record: SessionRecord): void {
  db.run(
    sql`INSERT INTO local_runtime_session_fts_keys (session_id) VALUES (${record.sessionId})
      ON CONFLICT DO NOTHING`,
  );
  const key = db.get<{ rowId: number }>(
    sql`SELECT fts_rowid AS rowId FROM local_runtime_session_fts_keys
      WHERE session_id = ${record.sessionId}`,
  );
  if (!key) throw new Error(`Session FTS key missing for ${record.sessionId}`);
  db.run(sql`DELETE FROM local_runtime_sessions_fts WHERE rowid = ${key.rowId}`);
  db.run(sql`INSERT INTO local_runtime_sessions_fts(
      rowid, session_id, session_id_terms, agent_name_terms, title_terms,
      workspace_dir_terms, purpose_terms, status_terms, session_type_terms
    ) VALUES (
      ${key.rowId}, ${record.sessionId}, ${toSessionSearchTerms(record.sessionId)},
      ${toSessionSearchTerms(record.agentName)}, ${toSessionSearchTerms(record.title)},
      ${toSessionSearchTerms(record.workspaceDir)}, ${toSessionSearchTerms(record.purpose)},
      ${toSessionSearchTerms(record.status)}, ${toSessionSearchTerms(record.sessionType)}
    )`);
}

export function deleteSessionSearchDocument(db: AppDb, sessionId: string): void {
  const key = db.get<{ rowId: number }>(
    sql`SELECT fts_rowid AS rowId FROM local_runtime_session_fts_keys
      WHERE session_id = ${sessionId}`,
  );
  if (key) db.run(sql`DELETE FROM local_runtime_sessions_fts WHERE rowid = ${key.rowId}`);
}

/**
 * 搜索的第一阶段：标题搜索文档命中关键词的 Session，和 Session 列表一样按最近更新顺序排列
 * （需求是“标题命中优先，同级按更新时间倒序”）。FTS 子查询只算一次，之后沿最近更新索引遍历
 * Session，取前 `limit + 1` 个落在命中集合里的。
 */
export function searchSessionIds(db: AppDb, options: SessionSearchOptions): SessionSearchIdPage {
  const keyword = normalizeSearchText(options.keyword);
  const query = toSessionSearchMatch(keyword);
  if (!query) return { sessionIds: [], hasMore: false };
  const fingerprint = searchFingerprint(options);
  const cursor = decodeSearchCursor(options.cursor, fingerprint);
  // 内容游标只会在标题匹配全部返回之后发出。
  if (cursor?.kind === 'content') return { sessionIds: [], hasMore: false };
  // 一元加号让这个条件不参与选索引：从 FTS 命中反查 Session 的话，最近更新顺序得临时排序。
  const rows = recencySearchRows(db, options, cursor?.after, [
    sql`+local_runtime_sessions.session_id IN (${titleMatchSessionIds(query)})`,
  ]);
  const page = rows.slice(0, options.limit);
  const hasMore = rows.length > options.limit;
  return {
    sessionIds: page.map(({ sessionId }) => sessionId),
    hasMore,
    ...(hasMore ? { nextCursor: encodeSearchCursor('title', page.at(-1), fingerprint) } : {}),
    // 标题命中的会话如果正文也命中，同样带上片段，界面上标题和正文都能看到命中。
    messageMatches: page.flatMap(({ sessionId }) =>
      sessionMessageMatch(db, sessionId, options.keyword),
    ),
  };
}

/**
 * 搜索的第二阶段，接在全部标题匹配之后：找出有消息按 `sessionHasMessageMatch` 命中关键词、
 * 但标题搜索文档没命中的 Session，按 Session 列表的最近更新顺序排列。沿最近更新索引逐个遍历
 * Session，每个都通过消息行索引检查，直到命中 `limit + 1` 个 Session。
 */
export function searchSessionContentIds(
  db: AppDb,
  options: SessionSearchOptions,
): SessionSearchIdPage {
  const keyword = normalizeSearchText(options.keyword);
  const query = toSessionSearchMatch(keyword);
  if (!query) return { sessionIds: [], hasMore: false };
  const fingerprint = searchFingerprint(options);
  const cursor = decodeSearchCursor(options.cursor, fingerprint);
  const rows = recencySearchRows(
    db,
    options,
    cursor?.kind === 'content' ? cursor.after : undefined,
    [
      sql`local_runtime_sessions.session_id NOT IN (${titleMatchSessionIds(query)})`,
      sessionHasMessageMatch(sql`local_runtime_sessions.session_id`, options.keyword),
    ],
  );
  const page = rows.slice(0, options.limit);
  const hasMore = rows.length > options.limit;
  return {
    sessionIds: page.map(({ sessionId }) => sessionId),
    hasMore,
    ...(hasMore ? { nextCursor: encodeSearchCursor('content', page.at(-1), fingerprint) } : {}),
    messageMatches: page.flatMap(({ sessionId }) =>
      sessionMessageMatch(db, sessionId, options.keyword),
    ),
  };
}

/** 两个阶段共用的遍历：可搜索的 Session 从游标位置起按最近更新顺序往下走，取满足条件的前 `limit + 1` 个。 */
function recencySearchRows(
  db: AppDb,
  options: SessionSearchOptions,
  after: RecencyCursor | undefined,
  match: readonly SqlFragment[],
): RecencyRow[] {
  const predicates: SqlFragment[] = [searchableSessionPredicate(options)];
  const cursor = recencyCursorPredicate(after);
  if (cursor) predicates.push(cursor);
  predicates.push(...match);
  const [updatedOrder, createdOrder, idOrder] = recencyOrder();
  return db.all<RecencyRow>(
    sql`SELECT session_id AS sessionId, updated_at_ms AS updatedAtMs, created_at_ms AS createdAtMs
      FROM local_runtime_sessions
      WHERE ${sql.and(predicates)}
      ORDER BY ${updatedOrder}, ${createdOrder}, ${idOrder}
      LIMIT ${options.limit + 1}`,
  );
}

/** 标题搜索文档命中关键词的 Session id。 */
function titleMatchSessionIds(query: string): SqlFragment {
  return sql`SELECT session_id FROM local_runtime_sessions_fts
    WHERE local_runtime_sessions_fts MATCH ${query}`;
}

/** 本页 Session 所属项目的 key，会话表按 `project_id` 连项目表一次读出，键是 sessionId。 */
export function sessionProjectKeys(
  db: AppDb,
  records: readonly SessionRecord[],
): Readonly<Record<string, string>> {
  if (records.length === 0) return {};
  const rows = db.all<{ sessionId: string; projectKey: string }>(
    sql`SELECT local_runtime_sessions.session_id AS sessionId, ${projectKeySql()} AS projectKey
      FROM local_runtime_sessions
      INNER JOIN local_runtime_projects
        ON local_runtime_projects.project_id = local_runtime_sessions.project_id
      WHERE local_runtime_sessions.session_id IN ${sql.in(records.map(({ sessionId }) => sessionId))}`,
  );
  return Object.fromEntries(rows.map(({ sessionId, projectKey }) => [sessionId, projectKey]));
}

/** 项目行的 key：`default` 或 `workspace:<项目目录>`。 */
function projectKeySql(): SqlFragment {
  return sql`CASE WHEN local_runtime_projects.project_kind = 'default' THEN 'default'
    ELSE 'workspace:' || local_runtime_projects.workspace_dir END`;
}

/** 本页每个 Session 再按索引查一次，取最新的命中消息；正文没有命中就没有。 */
function sessionMessageMatch(
  db: AppDb,
  sessionId: string,
  keyword: string,
): SessionSearchMessageMatch[] {
  const row = db.get<{ messageId: string; text: string } | undefined>(
    latestMessageMatch(sessionId, keyword),
  );
  return row
    ? [{ sessionId, messageId: row.messageId, snippet: messageSnippet(row.text, keyword) }]
    : [];
}

/**
 * 标题搜索和内容搜索会返回的 Session，也就是用户在侧栏能看到的 Session：已从侧栏移除的项目里的
 * 任务不算。再按筛选条件收窄：只看选中的工作目录，要求包含归档时不再排除归档。
 */
function searchableSessionPredicate(scope: SessionSearchScope): SqlFragment {
  const conditions: SqlFragment[] = [
    sql`local_runtime_sessions.columnar_version = 3`,
    ...(scope.includeArchived ? [] : [sql`local_runtime_sessions.archived = 0`]),
    sql`local_runtime_sessions.visibility <> 'hidden'`,
    sql`local_runtime_sessions.session_kind NOT IN ('peek', 'cron')`,
    sessionInVisibleProject(),
  ];
  const primaryAgent = primaryAgentSearchPredicate(scope.agentName);
  if (primaryAgent) conditions.push(primaryAgent);
  // 项目 key 和侧栏的项目一致；传了就以它为准，工作目录只给还不认项目 key 的旧调用方用。
  const workspaces = scope.projectKeys?.length
    ? projectKeysPredicate(scope.projectKeys)
    : workspaceDirsPredicate(scope.workspaceDirs);
  if (workspaces) conditions.push(workspaces);
  return sql`(${sql.and(conditions)})`;
}

function primaryAgentSearchPredicate(agentName: string | undefined): SqlFragment | undefined {
  if (!agentName) return undefined;
  // 一元加号让含两个名字的 IN 不参与选索引：按名字分段走索引的话，最近更新顺序得临时排序。
  return isPrimarySessionAgentName(agentName)
    ? sql`+local_runtime_sessions.agent_name IN (${PRIMARY_SESSION_AGENT_NAMES[0]}, ${PRIMARY_SESSION_AGENT_NAMES[1]})`
    : sql`local_runtime_sessions.agent_name = ${agentName}`;
}

/** Windows 路径不区分大小写，按小写比较。 */
const WINDOWS_PATH = /^[A-Za-z]:[\\/]|^\\\\/u;

/** 落在其中任一工作目录；每个目录按 `workspaceDir` 同样的规则比较。空列表不限。 */
function workspaceDirsPredicate(
  workspaceDirs: readonly string[] | undefined,
): SqlFragment | undefined {
  return workspaceDirs?.length ? sql.or(workspaceDirs.map(workspacePredicate)) : undefined;
}

function workspacePredicate(workspaceDir: string): SqlFragment {
  const normalized = normalizeAbsolutePath(workspaceDir);
  if (!normalized) return sql`0`;
  return WINDOWS_PATH.test(normalized)
    ? sql`lower(local_runtime_sessions.workspace_dir) = ${normalized.toLocaleLowerCase()}`
    : sql`local_runtime_sessions.workspace_dir = ${normalized}`;
}

/**
 * 属于其中任一项目的 Session。项目 key 和侧栏、项目接口一致：默认项目是 `default`，工作区项目是
 * `workspace:<项目目录>`（worktree 已归到主仓库）。Session 和项目的对应关系是 `project_id`。
 */
function projectKeysPredicate(projectKeys: readonly string[]): SqlFragment {
  // 一元加号让它不参与选索引：从项目索引反查会话的话，最近更新顺序得临时排序。
  return sql`+local_runtime_sessions.project_id IN (SELECT local_runtime_projects.project_id FROM local_runtime_projects
    WHERE ${projectKeySql()} IN (SELECT value FROM json_each(${JSON.stringify(projectKeys)})))`;
}

function toSessionSearchTerms(value: string | null | undefined): string {
  if (!value) return '';
  return [...normalizeSearchText(value)]
    .map((character) => `c${character.codePointAt(0)?.toString(16) ?? ''}`)
    .join(' ');
}

function toSessionSearchMatch(keyword: string): string {
  const terms = toSessionSearchTerms(keyword);
  return terms ? `"${terms}"` : '';
}

function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

/**
 * 标识游标属于哪一次搜索。哈希的是用户输入的原样关键词：消息文本按字面匹配它，
 * 标题匹配它规范化后的形式，所以指纹相同就说明匹配结果相同。筛选条件也算进去，
 * 换了项目或归档范围，旧游标就作废；不带筛选时指纹和之前一样。
 */
function searchFingerprint(options: SessionSearchOptions): string {
  const hash = createHash('sha256')
    .update(options.keyword.trim())
    .update('\u0000')
    .update(options.agentName ?? '');
  if (options.workspaceDirs?.length) {
    hash.update('\u0000workspaces\u0000').update(options.workspaceDirs.join('\u0000'));
  }
  if (options.projectKeys?.length) {
    hash.update('\u0000projects\u0000').update(options.projectKeys.join('\u0000'));
  }
  if (options.includeArchived) hash.update('\u0000archived');
  return hash.digest('base64url');
}

const CURSOR_KINDS = { title: 'search-title', content: 'search-content' } as const;

/** 标题游标总带位置；内容游标没有位置表示标题匹配填满了这一页，内容匹配从头开始。 */
function encodeSearchCursor(
  kind: SessionSearchCursor['kind'],
  last: RecencyRow | undefined,
  fingerprint: string,
): string {
  // 写入 Session 和 v3 回填都一定会存 created_at_ms，这里的兜底只是照搬 Session 列表游标
  // 解码 NULL 时的做法。
  const position = last
    ? { u: last.updatedAtMs, c: last.createdAtMs ?? last.updatedAtMs, s: last.sessionId }
    : {};
  return Buffer.from(
    JSON.stringify({ v: 1, k: CURSOR_KINDS[kind], f: fingerprint, ...position }),
  ).toString('base64url');
}

/** 旧版按 FTS 相关度翻页的标题游标（`k: 'search'`）不再认，按没有游标处理，从第一页开始。 */
function decodeSearchCursor(
  value: string | undefined,
  fingerprint: string,
): SessionSearchCursor | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString());
    if (!isRecord(parsed) || parsed.v !== 1 || parsed.f !== fingerprint) return undefined;
    return decodeSearchCursorBody(parsed);
  } catch {
    return undefined;
  }
}

function decodeSearchCursorBody(
  parsed: Readonly<Record<string, unknown>>,
): SessionSearchCursor | undefined {
  const kind = (['title', 'content'] as const).find((name) => CURSOR_KINDS[name] === parsed.k);
  if (!kind) return undefined;
  if (kind === 'content' && parsed.s === undefined) return { kind };
  const after = decodeRecencyPosition(parsed);
  return after ? { kind, after } : undefined;
}

function decodeRecencyPosition(
  parsed: Readonly<Record<string, unknown>>,
): RecencyCursor | undefined {
  if (
    !Number.isSafeInteger(parsed.u) ||
    !Number.isSafeInteger(parsed.c) ||
    typeof parsed.s !== 'string' ||
    !parsed.s
  ) {
    return undefined;
  }
  return {
    updatedAtMs: parsed.u as number,
    createdAtMs: parsed.c as number,
    sessionId: parsed.s,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
