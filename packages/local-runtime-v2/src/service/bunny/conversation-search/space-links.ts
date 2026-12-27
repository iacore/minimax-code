import { sql } from '../../../infra/db/sql.js';

import type { BunnyDb } from '../../../infra/db/bunny-store.js';
import type { SearchSpaceLinks } from '../../session-system/index.js';

/** The search index's Session → space links, read from the Bunny store's space links. */
export function createBunnyStoreSearchSpaceLinks(db: BunnyDb): SearchSpaceLinks {
  return {
    sessionSpace: (sessionId) =>
      db.get<{ spaceId: string }>(
        sql`SELECT space_id AS spaceId FROM local_runtime_task_space_sessions WHERE session_id = ${sessionId}`,
      )?.spaceId,
    spaceSessions: (spaceId) =>
      db
        .all<{ sessionId: string }>(
          sql`SELECT session_id AS sessionId FROM local_runtime_task_space_sessions WHERE space_id = ${spaceId}`,
        )
        .map((row) => row.sessionId),
  };
}
