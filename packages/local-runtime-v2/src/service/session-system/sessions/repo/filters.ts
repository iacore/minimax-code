import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { TRUSTED_LEGACY_IM_ROOT_PURPOSE_MARKER } from '@mavis/conversation-contract';

import type { SessionTreeFilter } from './contract.js';

/**
 * Session kinds that form their own internal tree and are never part of the
 * user-facing conversation tree. They can carry `sessionType: 'root'` of their
 * own, so any root-scoped scan or mutation must exclude them explicitly.
 */
export const INTERNAL_TREE_SESSION_KINDS = ['peek', 'cron'] as const;

export function sessionTreePredicate(options: SessionTreeFilter): SqlFragment | undefined {
  const clauses: SqlFragment[] = [];
  if (options.archived !== undefined) {
    clauses.push(sql`local_runtime_sessions.archived = ${options.archived ? 1 : 0}`);
  }
  if (!options.includeHidden) {
    clauses.push(sql`local_runtime_sessions.visibility <> 'hidden'`);
  }
  if (options.excludeInternalTreeSessions) {
    clauses.push(
      sql`local_runtime_sessions.session_kind NOT IN ${sql.in([...INTERNAL_TREE_SESSION_KINDS])}`,
    );
  }
  if (options.includeSessionKinds?.length) {
    clauses.push(
      sql`local_runtime_sessions.session_kind IN ${sql.in([...options.includeSessionKinds])}`,
    );
  }
  if (options.excludeSessionKinds?.length) {
    clauses.push(
      sql`local_runtime_sessions.session_kind NOT IN ${sql.in([...options.excludeSessionKinds])}`,
    );
  }
  const startsWith = startsWithPredicate(options.includePurposePrefix);
  if (startsWith) clauses.push(startsWith);
  const notStartsWith = notStartsWithPredicate(options.excludePurposePrefix);
  if (notStartsWith) clauses.push(notStartsWith);
  return clauses.length > 0 ? sql.and(clauses) : undefined;
}

/** Sidebar eligibility for ordinary Main conversations and trusted legacy IM roots. */
export function projectConversationRootPredicate(): SqlFragment {
  return sql.and([
    sql`local_runtime_sessions.session_type = 'root'`,
    sql`local_runtime_sessions.session_kind = 'conversation'`,
    sql.or([trustedLegacyImRootPurposePredicate(), notStartsWithPredicate('cron:')!]),
  ]);
}

/**
 * Project catalogs contain every parentless conversation-tree root: branch
 * roots and ordinary Agent roots alike.
 *
 * Why ordinary roots are admitted: the `session_count` trigger
 * (`migration-0006-session-storage-ddl.ts`) that maintains
 * `local_runtime_projects.session_count` never looked at `session_type`, so
 * excluding roots here made root-only Projects invisible to `listProjects`
 * (`gt(sessionCount, 0)` saw 0) while the persisted aggregate said 1 — the
 * client could then never read back the Project's `hidden` state. This
 * predicate is the query-side twin of that trigger and must stay aligned
 * with it, and with the UI mirror `isProjectSessionCountedRootTask`
 * (`packages/ui/.../archon-sidebar/utils.ts`).
 */
export function projectTaskRootPredicate(options: SessionTreeFilter): SqlFragment | undefined {
  const clauses: SqlFragment[] = [
    sql`local_runtime_sessions.parent_session_id IS NULL`,
    sql.or([
      sql`local_runtime_sessions.session_type = 'branch'`,
      // Ordinary Agent roots count toward Project aggregates (see the doc
      // comment above). Internal-tree roots (peek/cron) are still rejected
      // by `sessionTreePredicate` below — this widens the session_type axis
      // only.
      sql`local_runtime_sessions.session_type = 'root'`,
      // Legacy IM adoption whitelist. Fully covered by the broader root
      // branch above; kept because host-channel-composition still writes the
      // marker and removing it would silently change this predicate's shape
      // for no behavioral gain.
      sql`(local_runtime_sessions.session_type = 'root'
        AND local_runtime_sessions.session_kind = 'conversation'
        AND ${trustedLegacyImRootPurposePredicate()})`,
    ]),
  ];
  const tree = sessionTreePredicate(options);
  if (tree) clauses.push(tree);
  return sql.and(clauses);
}

function trustedLegacyImRootPurposePredicate(): SqlFragment {
  const markerLine = `\n${TRUSTED_LEGACY_IM_ROOT_PURPOSE_MARKER}`;
  return sql.or([
    sql`local_runtime_sessions.purpose = ${TRUSTED_LEGACY_IM_ROOT_PURPOSE_MARKER}`,
    sql`substr(local_runtime_sessions.purpose, -${markerLine.length}) = ${markerLine}`,
  ]);
}

function startsWithPredicate(prefix: string | undefined): SqlFragment | undefined {
  return prefix
    ? sql`substr(local_runtime_sessions.purpose, 1, ${prefix.length}) = ${prefix}`
    : undefined;
}

function notStartsWithPredicate(prefix: string | undefined): SqlFragment | undefined {
  return prefix
    ? sql`(local_runtime_sessions.purpose IS NULL
        OR substr(local_runtime_sessions.purpose, 1, ${prefix.length}) <> ${prefix})`
    : undefined;
}
