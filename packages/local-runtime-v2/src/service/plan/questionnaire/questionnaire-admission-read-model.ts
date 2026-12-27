import type { AppDb } from '../../../infra/db/client.js';
import { sql, type SqlFragment } from '../../../infra/db/sql.js';
import type { PlanQuestionnaireAdmissionReadModel } from './admission.js';

/** Typed, read-only Plan projection over the shared Questionnaire table. */
export function createPlanQuestionnaireAdmissionReadModel(): PlanQuestionnaireAdmissionReadModel {
  const safeMode = sql`CASE
    WHEN json_valid(request_json) = 1
    THEN COALESCE(
      json_extract(request_json, '$.mode'),
      CASE
        WHEN json_extract(request_json, '$.purpose')
          IN ('plan_enter_confirmation', 'plan_exit_review')
        THEN 'plan'
        ELSE 'questionnaire'
      END
    )
    ELSE NULL
  END`;
  return {
    hasAnyPendingInTransaction: (db, input) =>
      hasRow(
        db,
        sql`session_id = ${input.sessionId}
          AND status = 'pending'
          AND created_at >= ${input.createdAtCutoff}`,
      ),
    hasIncompletePlanLifecycleInTransaction: (db, input) =>
      hasRow(
        db,
        sql`session_id = ${input.sessionId}
          AND ${safeMode} = 'plan'
          ${
            input.excludeRequestId
              ? sql`AND request_id <> ${input.excludeRequestId}`
              : sql.literal('')
          }
          AND injected_at IS NULL
          AND (
            (status = 'pending' AND created_at >= ${input.createdAtCutoff})
            OR status IN ('answered', 'dismissed')
          )`,
      ),
  };
}

function hasRow(db: AppDb, predicate: SqlFragment): boolean {
  return Boolean(
    db.get<{ present: number }>(
      sql`SELECT 1 AS present FROM questionnaire_requests WHERE ${predicate} LIMIT 1`,
    ),
  );
}
