import type { AppDb } from '../../../../infra/db/client.js';
import { sql } from '../../../../infra/db/sql.js';
import type { SearchTokenizer } from './tokenizer.js';
import { defaultSearchTokenizer } from './tokenizer.js';

export interface TermMessage {
  readonly messageId: string;
  readonly createdAtMs: number;
  readonly body: string;
}

/**
 * Messages of one Session whose documents contain `term` as an exact phrase, newest
 * first and at most `limit` distinct messages, all written before `beforeMs` when it is
 * given. The word column is tried first; a term the segmenter split differently from
 * the document falls back to the character column.
 */
export function findTermMessages(
  db: AppDb,
  input: {
    readonly sessionId: string;
    readonly term: string;
    readonly limit: number;
    readonly beforeMs?: number;
    readonly tokenizer?: SearchTokenizer;
  },
): TermMessage[] {
  const tokenizer = input.tokenizer ?? defaultSearchTokenizer();
  const columns = tokenizer.segmentsWords
    ? ([
        ['words', tokenizer.words(input.term)],
        ['chars', tokenizer.chars(input.term)],
      ] as const)
    : ([['chars', tokenizer.chars(input.term)]] as const);
  for (const [column, tokens] of columns) {
    if (tokens.length === 0) continue;
    const phrase = `${column} : "${tokens.map((token) => token.text).join(' ')}"`;
    const found = distinctMessages(
      phraseRows(db, input.sessionId, phrase, input.beforeMs),
      input.limit,
    );
    if (found.length > 0) return found;
  }
  return [];
}

function phraseRows(
  db: AppDb,
  sessionId: string,
  phrase: string,
  beforeMs: number | undefined,
): TermMessage[] {
  return db.all<TermMessage>(
    sql`SELECT d.message_id AS messageId, d.created_at_ms AS createdAtMs, d.body AS body
      FROM local_runtime_message_search_fts
      INNER JOIN local_runtime_message_search_docs d
        ON d.id = local_runtime_message_search_fts.rowid
      WHERE local_runtime_message_search_fts MATCH ${phrase}
        AND d.session_id = ${sessionId}
        ${
          beforeMs === undefined
            ? sql.literal('')
            : sql`AND d.created_at_ms < ${beforeMs}`
        }
      ORDER BY d.created_at_ms DESC, d.id DESC`,
  );
}

function distinctMessages(rows: readonly TermMessage[], limit: number): TermMessage[] {
  const seen = new Set<string>();
  const result: TermMessage[] = [];
  for (const row of rows) {
    if (seen.has(row.messageId)) continue;
    seen.add(row.messageId);
    result.push(row);
    if (result.length >= limit) break;
  }
  return result;
}

/** Earliest write time of the given messages in the index; undefined when none is indexed. */
export function indexedMessageTime(
  db: AppDb,
  sessionId: string,
  messageIds: readonly string[],
): number | undefined {
  if (messageIds.length === 0) return undefined;
  const row = db.get<{ createdAtMs: number | null }>(
    sql`SELECT min(created_at_ms) AS createdAtMs
      FROM local_runtime_message_search_docs
      WHERE session_id = ${sessionId}
        AND ${sql.in('message_id', [...messageIds])}`,
  );
  return row?.createdAtMs ?? undefined;
}
