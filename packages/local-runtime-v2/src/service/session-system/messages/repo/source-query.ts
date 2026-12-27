import type { AppDb } from '../../../../infra/db/client.js';
import { sql } from '../../../../infra/db/sql.js';
import type {
  SessionSourceProjectionRepository,
  SessionSourceRecord,
  SessionSourceTurnRecord,
} from './source-query-contract.js';

export function createSessionSourceProjectionRepository(options: {
  readonly db: AppDb;
}): SessionSourceProjectionRepository {
  return new DrizzleSessionSourceProjectionRepository(options.db);
}

const SOURCE_COLUMNS = sql.literal(`
  tr.turn_id AS turnId,
  tr.msg_id AS messageId,
  tr.tool_call_id AS toolCallId,
  tr.resource_ordinal AS resourceOrdinal,
  tr.created_at_ms AS createdAtMs,
  r.source_id AS sourceId,
  r.resource_type AS resourceType,
  r.resource_data_json AS resourceDataJson,
  r.resource_data_version AS resourceDataVersion
`);

interface SourceRow {
  readonly turnId: string;
  readonly messageId: string;
  readonly toolCallId: string | null;
  readonly resourceOrdinal: number;
  readonly createdAtMs: number;
  readonly sourceId: string;
  readonly resourceType: string;
  readonly resourceDataJson: string;
  readonly resourceDataVersion: number;
}

class DrizzleSessionSourceProjectionRepository implements SessionSourceProjectionRepository {
  constructor(private readonly db: AppDb) {}

  async list(input: {
    readonly sessionId: string;
    readonly limit: number;
    readonly beforeRowId?: number;
  }) {
    const aggregate = this.db.get<{ sourcedTurnCount: number; sourceCount: number }>(
      sql`SELECT count(distinct turn_id) AS sourcedTurnCount, count(*) AS sourceCount
        FROM session_turn_resources
        WHERE session_id = ${input.sessionId}`,
    );

    const turnRows = this.db.all<{
      readonly turnId: string;
      readonly sourceStartedAtMs: number;
      readonly cursorRowId: number;
    }>(
      sql`SELECT tr.turn_id AS turnId,
          min(tr.created_at_ms) AS sourceStartedAtMs,
          max(m.id) AS cursorRowId
        FROM session_turn_resources tr
        INNER JOIN local_runtime_message_rows m
          ON m.session_id = tr.session_id AND m.msg_id = tr.msg_id
        WHERE tr.session_id = ${input.sessionId}
        GROUP BY tr.turn_id
        ${
          input.beforeRowId === undefined
            ? sql.literal('')
            : sql`HAVING max(m.id) < ${input.beforeRowId}`
        }
        ORDER BY max(m.id) DESC
        LIMIT ${input.limit + 1}`,
    );

    const hasMore = turnRows.length > input.limit;
    const selectedTurnRows = hasMore ? turnRows.slice(0, input.limit) : turnRows;
    const turnIds = selectedTurnRows.map((turn) => turn.turnId);
    const sourceRows =
      turnIds.length === 0
        ? []
        : this.db.all<SourceRow>(
            sql`SELECT ${SOURCE_COLUMNS}
              FROM session_turn_resources tr
              INNER JOIN local_runtime_message_rows m
                ON m.session_id = tr.session_id AND m.msg_id = tr.msg_id
              INNER JOIN session_resources r
                ON r.session_id = tr.session_id AND r.resource_index = tr.resource_index
              WHERE tr.session_id = ${input.sessionId}
                AND ${sql.in('tr.turn_id', turnIds)}
              ORDER BY tr.resource_ordinal ASC, m.id ASC`,
          );
    const sourcesByTurnId = new Map<string, SessionSourceRecord[]>();
    for (const row of sourceRows) {
      if (!row.toolCallId) continue;
      const sources = sourcesByTurnId.get(row.turnId) ?? [];
      sources.push(toSourceRecord(row));
      sourcesByTurnId.set(row.turnId, sources);
    }

    const recentSources = this.db
      .all<SourceRow>(
        sql`SELECT ${SOURCE_COLUMNS}
          FROM session_turn_resources tr
          INNER JOIN local_runtime_message_rows m
            ON m.session_id = tr.session_id AND m.msg_id = tr.msg_id
          INNER JOIN session_resources r
            ON r.session_id = tr.session_id AND r.resource_index = tr.resource_index
          WHERE tr.session_id = ${input.sessionId}
            AND tr.tool_call_id IS NOT NULL
          ORDER BY m.id DESC, tr.resource_ordinal DESC
          LIMIT 4`,
      )
      .map(toSourceRecord);

    const turns: SessionSourceTurnRecord[] = selectedTurnRows.flatMap((turn) => {
      const sources = sourcesByTurnId.get(turn.turnId) ?? [];
      return sources.length > 0 ? [{ ...turn, sources }] : [];
    });
    return {
      sourcedTurnCount: aggregate?.sourcedTurnCount ?? 0,
      sourceCount: aggregate?.sourceCount ?? 0,
      recentSources,
      turns,
      hasMore,
    };
  }

  async hasOccurrence(sessionId: string, messageId: string, toolCallId: string): Promise<boolean> {
    return Boolean(
      this.db.get<{ messageId: string }>(
        sql`SELECT msg_id AS messageId FROM session_turn_resources
          WHERE session_id = ${sessionId}
            AND msg_id = ${messageId}
            AND tool_call_id = ${toolCallId}
          LIMIT 1`,
      ),
    );
  }
}

function toSourceRecord(row: SourceRow): SessionSourceRecord {
  return {
    sourceId: row.sourceId,
    resourceType: row.resourceType,
    resourceDataJson: row.resourceDataJson,
    resourceDataVersion: row.resourceDataVersion,
    messageId: row.messageId,
    toolCallId: row.toolCallId ?? '',
    resourceOrdinal: row.resourceOrdinal,
    createdAtMs: row.createdAtMs,
  };
}
