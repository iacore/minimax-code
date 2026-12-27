import type { AppDb } from '../../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import type {
  SessionUsageRepository,
  SessionUsageRepositoryOptions,
  SessionUsageInsert,
  SessionUsageRow,
  UsageRange,
  UsageSummary,
} from './contract.js';
import { validateUsageInsert } from './policy.js';

export function createSessionUsageRepository(
  options: SessionUsageRepositoryOptions,
): SessionUsageRepository {
  return new DrizzleSessionUsageRepository(options);
}
class DrizzleSessionUsageRepository implements SessionUsageRepository {
  constructor(private readonly options: SessionUsageRepositoryOptions) {}
  async append(row: SessionUsageInsert) {
    validateUsageInsert(row);
    this.options.db.run(
      sql`INSERT INTO local_runtime_token_usage (
          session_id, agent_name, framework_type, turn_id, model, ts,
          input_tokens, output_tokens, reasoning_tokens, cache_read_tokens,
          cache_write_tokens, cost_usd, raw
        ) VALUES (
          ${row.sessionId}, ${row.agentName}, ${row.frameworkType}, ${row.turnId},
          ${row.model}, ${row.ts}, ${row.inputTokens}, ${row.outputTokens},
          ${row.reasoningTokens}, ${row.cacheReadTokens}, ${row.cacheWriteTokens},
          ${row.costUsd}, ${row.raw}
        )`,
    );
  }
  async listBySession(sessionId: string, range?: UsageRange) {
    const predicates: SqlFragment[] = [
      sql`session_id = ${sessionId}`,
      ...usageRangePredicates(range),
    ];
    return this.options.db
      .all<UsageRow>(
        sql`SELECT ${USAGE_COLUMNS} FROM local_runtime_token_usage
          WHERE ${sql.and(predicates)}
          ORDER BY ts ASC, id ASC`,
      )
      .map(decode);
  }
  async summarizeBySession(sessionId: string, range?: UsageRange) {
    return this.summarize([sql`session_id = ${sessionId}`, ...usageRangePredicates(range)]);
  }
  async summarizeGlobal(range?: UsageRange) {
    return this.summarize(usageRangePredicates(range));
  }
  async summarizeGroupBy(group: 'agent' | 'session' | 'model' | 'day', range?: UsageRange) {
    const key = usageGroupExpression(group);
    const predicates = usageRangePredicates(range);
    const where = predicates.length > 0 ? sql`WHERE ${sql.and(predicates)}` : sql.literal('');
    const rows = this.options.db.all<UsageGroupRow>(
      sql`SELECT ${key} AS key, ${SUMMARY_COLUMNS}
        FROM local_runtime_token_usage
        ${where}
        GROUP BY ${key}
        ORDER BY ${key} ASC`,
    );
    return rows.map((row) => ({
      key: usageGroupKey(group, row.key),
      summary: summaryFromRow(numericSummaryRow(row)),
    }));
  }
  async deleteSession(sessionId: string) {
    this.options.db.run(
      sql`DELETE FROM local_runtime_token_usage WHERE session_id = ${sessionId}`,
    );
  }
  private summarize(predicates: readonly SqlFragment[]): UsageSummary {
    const where = predicates.length > 0 ? sql`WHERE ${sql.and(predicates)}` : sql.literal('');
    const row = this.options.db.get<SummaryRow>(
      sql`SELECT ${SUMMARY_COLUMNS} FROM local_runtime_token_usage ${where}`,
    );
    return summaryFromRow(numericSummaryRow(row ?? emptySummaryRow()));
  }
}

const USAGE_COLUMNS = sql.literal(`
  id, session_id AS sessionId, agent_name AS agentName, framework_type AS frameworkType,
  turn_id AS turnId, model, ts AS timestamp, input_tokens AS inputTokens,
  output_tokens AS outputTokens, reasoning_tokens AS reasoningTokens,
  cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens,
  cost_usd AS costUsd, raw
`);

const SUMMARY_COLUMNS = sql.literal(`
  coalesce(sum(input_tokens), 0) AS inputTokens,
  coalesce(sum(output_tokens), 0) AS outputTokens,
  coalesce(sum(reasoning_tokens), 0) AS reasoningTokens,
  coalesce(sum(cache_read_tokens), 0) AS cacheReadTokens,
  coalesce(sum(cache_write_tokens), 0) AS cacheWriteTokens,
  coalesce(sum(cost_usd), 0) AS costUsd,
  count(*) AS turns
`);

interface UsageRow {
  readonly id: number;
  readonly sessionId: string;
  readonly agentName: string;
  readonly frameworkType: string;
  readonly turnId: string | null;
  readonly model: string | null;
  readonly timestamp: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number | null;
  readonly raw: string | null;
}

interface SummaryRow {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number;
  readonly turns: number;
}

type UsageGroupRow = SummaryRow & { readonly key: string | number };

function decode(row: UsageRow): SessionUsageRow {
  return {
    id: row.id,
    sessionId: row.sessionId,
    agentName: row.agentName,
    frameworkType: row.frameworkType,
    turnId: row.turnId,
    model: row.model,
    ts: row.timestamp,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    reasoningTokens: row.reasoningTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    costUsd: row.costUsd,
    raw: row.raw,
  };
}
function usageRangePredicates(range?: UsageRange): SqlFragment[] {
  const predicates: SqlFragment[] = [];
  if (range?.from !== undefined) predicates.push(sql`ts >= ${range.from}`);
  if (range?.to !== undefined) predicates.push(sql`ts <= ${range.to}`);
  return predicates;
}

function usageGroupExpression(group: 'agent' | 'session' | 'model' | 'day'): SqlFragment {
  if (group === 'agent') return sql`agent_name`;
  if (group === 'session') return sql`session_id`;
  if (group === 'model') return sql`coalesce(model, 'unknown')`;
  return sql`CAST(ts / 86400000 AS INTEGER)`;
}

function usageGroupKey(
  group: 'agent' | 'session' | 'model' | 'day',
  value: string | number,
): string {
  if (group !== 'day') return String(value);
  const date = new Date(Number(value) * 86_400_000);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function numericSummaryRow(row: SummaryRow): SummaryRow {
  return {
    ...row,
    inputTokens: Number(row.inputTokens),
    outputTokens: Number(row.outputTokens),
    reasoningTokens: Number(row.reasoningTokens),
    cacheReadTokens: Number(row.cacheReadTokens),
    cacheWriteTokens: Number(row.cacheWriteTokens),
    costUsd: Number(row.costUsd),
    turns: Number(row.turns),
  };
}

function emptySummaryRow(): SummaryRow {
  return {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 0,
  };
}

function summaryFromRow(totals: SummaryRow): UsageSummary {
  return {
    ...totals,
    totalTokens: totals.inputTokens + totals.outputTokens + totals.reasoningTokens,
  };
}
