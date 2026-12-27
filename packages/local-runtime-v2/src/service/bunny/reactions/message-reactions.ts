import { sql } from '../../../infra/db/sql.js';

import type { BunnyDb } from '../../../infra/db/bunny-store.js';
import { isReactionEmoji, type BunnyMessageReaction } from './reaction-values.js';

export interface SetBunnyMessageReactionInput {
  readonly sessionId: string;
  readonly messageId: string;
  readonly partId: string;
  /** Absent or empty: take the bubble's emoji back. */
  readonly emoji?: string;
}

/** A request the reaction owner refuses; `status` is the HTTP status it answers with. */
export class BunnyMessageReactionError extends Error {
  constructor(
    readonly status: 400,
    readonly code: 'INVALID_ARGUMENTS',
    message: string,
  ) {
    super(message);
    this.name = 'BunnyMessageReactionError';
  }
}

const ID_LIMIT = 512;

/**
 * The user's emoji on Bunny's replies in its main conversation, at most one per bubble. Only the
 * current main conversation takes them. They are stored and shown back to the user; Bunny's Turns
 * do not read them yet.
 */
export function createBunnyMessageReactions(options: {
  readonly db: BunnyDb;
  readonly nowMs: () => number;
  readonly isMainConversation: (sessionId: string) => Promise<boolean>;
}) {
  const { db } = options;
  return {
    /** A session's reactions, oldest change first. */
    list: (sessionId: string): BunnyMessageReaction[] =>
      db.all<BunnyMessageReaction>(
        sql`
          SELECT session_id AS sessionId, message_id AS messageId, part_id AS partId,
                 emoji AS emoji, updated_at_ms AS updatedAtMs
          FROM local_runtime_bunny_message_reactions
          WHERE session_id = ${sessionId}
          ORDER BY updated_at_ms ASC
        `,
      ),

    async set(input: SetBunnyMessageReactionInput): Promise<BunnyMessageReaction | undefined> {
      const sessionId = requiredId(input.sessionId, 'session_id');
      const messageId = requiredId(input.messageId, 'message_id');
      const partId = requiredId(input.partId, 'part_id');
      const emoji = input.emoji ?? '';
      if (emoji && !isReactionEmoji(emoji)) throw invalid('emoji must be a single emoji');
      if (!(await options.isMainConversation(sessionId)))
        throw invalid('session_id is not the Bunny main conversation');
      if (!emoji) {
        db.run(sql`
          DELETE FROM local_runtime_bunny_message_reactions
          WHERE session_id = ${sessionId} AND message_id = ${messageId} AND part_id = ${partId}
        `);
        return undefined;
      }
      const changed = {
        emoji,
        updatedAtMs: options.nowMs(),
      };
      db.run(sql`
        INSERT INTO local_runtime_bunny_message_reactions
          (session_id, message_id, part_id, emoji, updated_at_ms)
        VALUES (${sessionId}, ${messageId}, ${partId}, ${changed.emoji}, ${changed.updatedAtMs})
        ON CONFLICT (session_id, message_id, part_id) DO UPDATE SET
          emoji = excluded.emoji,
          updated_at_ms = excluded.updated_at_ms
      `);
      return { sessionId, messageId, partId, ...changed };
    },
  };
}

export type BunnyMessageReactions = ReturnType<typeof createBunnyMessageReactions>;

function requiredId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > ID_LIMIT)
    throw invalid(`${field} is required`);
  return value;
}

function invalid(message: string): BunnyMessageReactionError {
  return new BunnyMessageReactionError(400, 'INVALID_ARGUMENTS', message);
}
