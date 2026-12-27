import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import { DEFAULT_PROJECT_ORDER_INDEX } from '../../../infra/db/schema/projects.js';

/**
 * Position of a project in the sidebar list, the latest first: when it joined the list
 * (`listed_at_ms`, m0070), otherwise when it was created. Adding, moving or running tasks never
 * changes it, so the list stays where the user left it.
 */
export const projectListPositionExpression: SqlFragment = sql`COALESCE(local_runtime_projects.listed_at_ms, local_runtime_projects.created_at_ms)`;

/**
 * Column values that list a project first again, as a newly created one: a project the user
 * creates again, or a removed project that comes back. The position stays above every other
 * project even when a stored one is ahead of the clock; with `unhide` the project is shown again
 * too. Every write that brings a project back spreads these, so showing a project again always
 * lists it first.
 */
export function listedFirstValues(
  db: AppDb,
  nowMs: number,
  { unhide = false }: { unhide?: boolean } = {},
): { listedAtMs: number; hidden?: 0 } {
  const top = db.get<{ position: number | null }>(
    sql`SELECT MAX(${projectListPositionExpression}) AS position FROM local_runtime_projects`,
  )?.position;
  return {
    listedAtMs: Math.max(nowMs, Number(top ?? 0) + 1),
    ...(unhide ? { hidden: 0 as const } : {}),
  };
}

/** Room left between neighbouring positions when the list is renumbered. */
const RENUMBERED_POSITION_STEP = 1024;

/**
 * Places a project right below another one in the sidebar list (the user dragging it), or first
 * without one, as a newly created project. Only the moved project's position changes: it takes a
 * value halfway between its new neighbours. When they leave no room (equal or adjacent
 * positions), every project is first renumbered in its current order, `RENUMBERED_POSITION_STEP`
 * apart below the current top, so a project created later still lists first.
 */
export function moveProjectInList(
  db: AppDb,
  projectId: number,
  afterProjectId: number | null,
  nowMs: number,
): void {
  normalizeListedOrder(db);
  let listedAtMs: number | undefined;
  if (afterProjectId === null) {
    listedAtMs = listedFirstValues(db, nowMs).listedAtMs;
  } else {
    listedAtMs = positionBelow(db, projectId, afterProjectId);
    if (listedAtMs === undefined) {
      renumberProjectList(db);
      listedAtMs = positionBelow(db, projectId, afterProjectId);
    }
  }
  if (listedAtMs === undefined) return;
  db.run(
    sql`UPDATE local_runtime_projects SET listed_at_ms = ${listedAtMs}
      WHERE project_id = ${projectId}`,
  );
}

/**
 * The position that lists a project right below `afterProjectId`, or undefined when the anchor is
 * gone or its neighbour below leaves no room. The list orders by position, then by project id.
 */
function positionBelow(db: AppDb, projectId: number, afterProjectId: number): number | undefined {
  const anchor = db.get<{ position: number }>(
    sql`SELECT ${projectListPositionExpression} AS position
      FROM local_runtime_projects WHERE project_id = ${afterProjectId}`,
  );
  if (!anchor) return undefined;
  const upper = Number(anchor.position);
  const next = db.get<{ position: number }>(
    sql`SELECT ${projectListPositionExpression} AS position
      FROM local_runtime_projects
      WHERE project_id <> ${projectId}
        AND (${projectListPositionExpression} < ${upper}
          OR (${projectListPositionExpression} = ${upper} AND project_id > ${afterProjectId}))
      ORDER BY ${projectListPositionExpression} DESC, project_id ASC
      LIMIT 1`,
  );
  if (!next) return upper - RENUMBERED_POSITION_STEP;
  const lower = Number(next.position);
  return upper - lower >= 2 ? Math.floor((upper + lower) / 2) : undefined;
}

/**
 * The list sorts by `order_index` before position, and an unpinned project keeps a pin order only
 * from older data: v1 left it when a project was unpinned, while v2 resets it. Such a project stays
 * on top whatever its position, so a drag would not stick. Before a drag, give every unpinned
 * project a position in the order the list shows them now, `RENUMBERED_POSITION_STEP` apart below
 * the current top, and reset its `order_index`: the list looks the same and positions alone order
 * it from then on. Pinned projects keep both, so they still return to their place when unpinned.
 */
function normalizeListedOrder(db: AppDb): void {
  const legacy = db.get<{ projectId: number }>(
    sql`SELECT project_id AS projectId FROM local_runtime_projects
      WHERE pinned = 0 AND order_index <> ${DEFAULT_PROJECT_ORDER_INDEX}
      LIMIT 1`,
  );
  if (!legacy) return;
  const rows = db.all<{ projectId: number; position: number }>(
    sql`SELECT project_id AS projectId, ${projectListPositionExpression} AS position
      FROM local_runtime_projects
      WHERE pinned = 0
      ORDER BY order_index ASC, ${projectListPositionExpression} DESC, project_id ASC`,
  );
  const top = Math.max(...rows.map(({ position }) => Number(position)));
  rows.forEach(({ projectId }, index) => {
    db.run(
      sql`UPDATE local_runtime_projects
        SET listed_at_ms = ${top - index * RENUMBERED_POSITION_STEP},
          order_index = ${DEFAULT_PROJECT_ORDER_INDEX}
        WHERE project_id = ${projectId}`,
    );
  });
}

/** Spreads every project's position `RENUMBERED_POSITION_STEP` apart, keeping the order and top. */
function renumberProjectList(db: AppDb): void {
  const rows = db.all<{ projectId: number; position: number }>(
    sql`SELECT project_id AS projectId, ${projectListPositionExpression} AS position
      FROM local_runtime_projects
      ORDER BY ${projectListPositionExpression} DESC, project_id ASC`,
  );
  const top = Number(rows[0]?.position ?? 0);
  rows.forEach(({ projectId }, index) => {
    db.run(
      sql`UPDATE local_runtime_projects
        SET listed_at_ms = ${top - index * RENUMBERED_POSITION_STEP}
        WHERE project_id = ${projectId}`,
    );
  });
}
