import * as schema from '@db/schema';

import { alias } from 'drizzle-orm/pg-core';
import { and, asc, db, eq, inArray, isNull, lt, ne, or, sql, type DbOrTxClient, type SQL } from '@db/drizzle';
import { onboardingCountsSql } from './onboarding';
import { profileDisplayName } from './names';
import type { ApprLinkedRowRef, ApprNextReviewRef } from './enrolment';

// Gecko Apprenticeships — summary dashboard aggregates. No access control here: the service passes the scope in
// (ADMIN → org, TUTOR → restrictToTutorId). Learner/OTJ/review/gateway numbers are NOT computed here: the service
// derives them from listSummaryRows (the learners-table rows, only the columns the tiles need) with the same JS rules
// as the list, so the dashboard can never disagree with the lists. Everything else below is GROUP BY counts.

export interface SummaryScope {
  organizationId: string;
  programmeId?: string;
  /** Programme type of the row's OWN programme (evidence / task belong to one half of a pair). */
  type?: 'DIPLOMA' | 'STANDARD';
  /** TUTOR actor: only rows this tutor reaches (named tutor or programme tutor). */
  restrictToTutorId?: string;
}

function typeSql(programmeIdCol: string, type: string): SQL {
  return sql`exists (select 1 from appr_programme tp where tp.id = ${sql.raw(programmeIdCol)} and tp.type = ${type})`;
}

// ── The closed (withdrawn) apprenticeship rule, set-based ──
// Same rule as withdrawn.ts (apprenticeshipClosedSql / apprenticeshipClosedByLearnerSql): CLOSED = the carrier
// (coalesce(primary_enrolment_id, id)) is withdrawn AND no component of it is still active. Written as NOT EXISTS whose
// only correlation is an equality on the outer row, so Postgres plans a hash ANTI JOIN against the small set of closed
// carriers (built once) instead of re-running the carrier lookup for every outer row (D1-07: 510k loops on evidence).
// The by-learner form relies on appr_enrolment_programme_learner_unique (programme_id, learner_id), so "the enrolment of
// this learner + programme" is at most one row, exactly like the original's `limit 1` lookup.
function openSql(correlation: string): SQL {
  return sql.raw(
    'not exists (select 1 from appr_enrolment ox join appr_enrolment ck on ck.id = coalesce(ox.primary_enrolment_id, ox.id) ' +
      `where ${correlation} and ck.withdrawn_at is not null ` +
      'and not exists (select 1 from appr_enrolment cc where cc.primary_enrolment_id = ck.id and cc.withdrawn_at is null))'
  );
}

/** SQL: the apprenticeship that enrolment `enrolmentIdCol` (a raw qualified column, either half) belongs to is NOT closed. */
export function openApprenticeshipSql(enrolmentIdCol: string): SQL {
  return openSql(`ox.id = ${enrolmentIdCol}`);
}

/** SQL: like openApprenticeshipSql, for rows keyed by learner + programme (evidence) instead of enrolment id. */
export function openApprenticeshipByLearnerSql(learnerCol: string, programmeCol: string): SQL {
  return openSql(`ox.learner_id = ${learnerCol} and ox.programme_id = ${programmeCol}`);
}

/**
 * SQL: tutorReachSql (tutors.ts) — named tutor (allocation) OR programme tutor OR programme tutor of the linked half —
 * written with uncorrelated IN lists. Same truth value row for row (every compared column is NOT NULL), but Postgres
 * evaluates each list ONCE as a hashed SubPlan instead of three correlated EXISTS per outer row. That also keeps the
 * plan cost under jit_above_cost: the correlated form tipped a tutor's org-wide counts into JIT (~0.8 s compile).
 */
export function tutorReachInSql(learnerCol: string, programmeCol: string, tutorId: string): SQL {
  const l = sql.raw(learnerCol);
  const p = sql.raw(programmeCol);
  return sql`(${l} in (select ta.learner_id from tutor_allocation ta where ta.tutor_id = ${tutorId} and ta.scoped = false)
    or ${p} in (select apt.programme_id from appr_programme_tutor apt where apt.tutor_id = ${tutorId})
    or (${l}, ${p}) in (select me.learner_id, me.programme_id from appr_enrolment me
      join appr_enrolment lk on (lk.primary_enrolment_id = me.id or lk.id = me.primary_enrolment_id)
      join appr_programme_tutor lpt on lpt.programme_id = lk.programme_id where lpt.tutor_id = ${tutorId}))`;
}

function evidenceCountConditions(scope: SummaryScope): (SQL | undefined)[] {
  const ev = schema.apprEvidence;
  const conditions: (SQL | undefined)[] = [eq(ev.organizationId, scope.organizationId)];
  if (scope.programmeId) conditions.push(eq(ev.programmeId, scope.programmeId));
  if (scope.type) conditions.push(typeSql('"appr_evidence"."programme_id"', scope.type));
  // A withdrawn (closed) apprenticeship is out of the dashboard.
  conditions.push(openApprenticeshipByLearnerSql('"appr_evidence"."learner_id"', '"appr_evidence"."programme_id"'));
  if (scope.restrictToTutorId) {
    conditions.push(
      tutorReachInSql('"appr_evidence"."learner_id"', '"appr_evidence"."programme_id"', scope.restrictToTutorId)
    );
  }
  return conditions;
}

/** Evidence rows per status (SUBMITTED = the To mark queue, same rule), scoped like the To mark list. */
export async function countEvidenceByStatus(scope: SummaryScope, client: DbOrTxClient = db) {
  const ev = schema.apprEvidence;
  const rows = await client
    .select({ status: ev.status, n: sql<number>`count(*)::int` })
    .from(ev)
    .where(and(...evidenceCountConditions(scope)))
    .groupBy(ev.status);
  return new Map(rows.map((r) => [r.status, r.n]));
}

/**
 * The To mark badge: SUBMITTED evidence only — exactly countEvidenceByStatus(scope).get('SUBMITTED') (same conditions
 * builder), but it reads only the SUBMITTED slice of idx_appr_evidence_org_status_created.
 */
export async function countSubmittedEvidence(scope: SummaryScope, client: DbOrTxClient = db) {
  const ev = schema.apprEvidence;
  const [row] = await client
    .select({ n: sql<number>`count(*)::int` })
    .from(ev)
    .where(and(...evidenceCountConditions(scope), eq(ev.status, 'SUBMITTED')));
  return Number(row?.n ?? 0);
}

/** Tasks per status, scoped like the overdue list. */
export async function countTasksByStatus(scope: SummaryScope, client: DbOrTxClient = db) {
  const t = schema.apprTask;
  const conditions: (SQL | undefined)[] = [eq(t.organizationId, scope.organizationId)];
  if (scope.programmeId) conditions.push(eq(t.programmeId, scope.programmeId));
  if (scope.type) conditions.push(typeSql('"appr_task"."programme_id"', scope.type));
  conditions.push(openApprenticeshipSql('"appr_task"."enrolment_id"'));
  if (scope.restrictToTutorId) {
    conditions.push(tutorReachInSql('"appr_task"."learner_id"', '"appr_task"."programme_id"', scope.restrictToTutorId));
  }
  const rows = await client
    .select({ status: t.status, n: sql<number>`count(*)::int` })
    .from(t)
    .where(and(...conditions))
    .groupBy(t.status);
  return new Map(rows.map((r) => [r.status, r.n]));
}

/**
 * IQA samples waiting on someone: PENDING = not decided yet; awaitingAck = decided (AGREE or DISAGREE) but the assessor
 * has not acknowledged. For a tutor (`assessorId`) only samples on evidence they accepted; admin → the whole org.
 */
export async function countIqaOpen(
  scope: { organizationId: string; programmeId?: string; type?: 'DIPLOMA' | 'STANDARD'; assessorId?: string },
  client: DbOrTxClient = db
) {
  const s = schema.apprIqaSample;
  const conditions: (SQL | undefined)[] = [eq(s.organizationId, scope.organizationId)];
  if (scope.assessorId) conditions.push(eq(s.assessorId, scope.assessorId));
  if (scope.programmeId) {
    conditions.push(
      sql`exists (select 1 from appr_enrolment ie where ie.id = ${sql.raw('"appr_iqa_sample"."enrolment_id"')} and ie.programme_id = ${scope.programmeId})`
    );
  }
  conditions.push(openApprenticeshipSql('"appr_iqa_sample"."enrolment_id"'));
  if (scope.type) {
    conditions.push(
      sql`exists (select 1 from appr_enrolment ie join appr_programme ip on ip.id = ie.programme_id where ie.id = ${sql.raw('"appr_iqa_sample"."enrolment_id"')} and ip.type = ${scope.type})`
    );
  }
  const [row] = await client
    .select({
      pending: sql<number>`count(*) filter (where ${s.outcome} = 'PENDING')::int`,
      awaitingAck: sql<number>`count(*) filter (where ${s.outcome} <> 'PENDING' and ${s.acknowledgedAt} is null)::int`
    })
    .from(s)
    .where(and(...conditions));
  return { pending: row?.pending ?? 0, awaitingAck: row?.awaitingAck ?? 0 };
}

/**
 * Units complete / total of the linked COMPONENT of each given carrier (a pair's gateway counts units across both
 * qualifications). Carriers without a component are absent from the map. One statement.
 */
export async function listLinkedUnitCounts(carrierIds: string[], client: DbOrTxClient = db) {
  if (carrierIds.length === 0) return new Map<string, { total: number; complete: number }>();
  const ids = sql.join(
    carrierIds.map((id) => sql`${id}::uuid`),
    sql`, `
  );
  const res = await client.execute<{ carrier_id: string; total: number; complete: number }>(
    sql`select c.primary_enrolment_id as carrier_id, count(eu.unit_id)::int as total,
      (count(eu.unit_id) filter (where eu.completed_at is not null))::int as complete
      from appr_enrolment c left join appr_enrolment_unit eu on eu.enrolment_id = c.id
      where c.primary_enrolment_id in (${ids}) group by c.primary_enrolment_id`
  );
  const rows = (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as {
    carrier_id: string;
    total: number;
    complete: number;
  }[];
  return new Map(rows.map((r) => [r.carrier_id, { total: Number(r.total), complete: Number(r.complete) }]));
}

/**
 * Overdue tasks like listOverdueTasks (tasks.ts), optionally also scoped by the task's programme TYPE. The summary uses
 * this for its overdue tile + top-10 list (with or without the type filter): same rows, order and total as
 * listOverdueTasks for the columns the summary reads. The total is a separate lean count (no `count(*) over()`, which
 * forced every matching row through a WindowAgg just to return one page) and is skipped when the page alone proves it.
 * Every row carries `total`, as before (an empty page returns [] as before).
 */
export async function listOverdueTasksByType(
  scope: SummaryScope,
  today: string,
  page: { limit: number; offset: number },
  client: DbOrTxClient = db
) {
  const t = schema.apprTask;
  const conditions: (SQL | undefined)[] = [
    eq(t.organizationId, scope.organizationId),
    lt(t.dueDate, today),
    ne(t.status, 'COMPLETE')
  ];
  if (scope.programmeId) conditions.push(eq(t.programmeId, scope.programmeId));
  if (scope.type) conditions.push(eq(schema.apprProgramme.type, scope.type));
  conditions.push(openApprenticeshipSql('"appr_task"."enrolment_id"'));
  if (scope.restrictToTutorId) {
    conditions.push(tutorReachInSql('"appr_task"."learner_id"', '"appr_task"."programme_id"', scope.restrictToTutorId));
  }
  const where = and(...conditions);
  const rows = await client
    .select({
      id: t.id,
      title: t.title,
      dueDate: t.dueDate,
      enrolmentId: t.enrolmentId,
      learnerId: t.learnerId,
      learnerName: profileDisplayName,
      programmeId: t.programmeId,
      programmeTitle: schema.apprProgramme.title
    })
    .from(t)
    .innerJoin(schema.profile, eq(schema.profile.id, t.learnerId))
    .innerJoin(schema.apprProgramme, eq(schema.apprProgramme.id, t.programmeId))
    .where(where)
    .orderBy(asc(t.dueDate), asc(t.id))
    .limit(page.limit)
    .offset(page.offset);
  if (rows.length === 0) return [];
  let total = page.offset + rows.length;
  if (rows.length >= page.limit) {
    // A full page: count the rest. Same joins as the page (an inner join drops a task whose profile/programme is gone).
    const [c] = await client
      .select({ n: sql<number>`count(*)::int` })
      .from(t)
      .innerJoin(schema.profile, eq(schema.profile.id, t.learnerId))
      .innerJoin(schema.apprProgramme, eq(schema.apprProgramme.id, t.programmeId))
      .where(where);
    total = Number(c?.n ?? 0);
  }
  return rows.map((r) => ({ ...r, total }));
}

// ── The learner pass of the summary ──

/** One learners-table row, only the columns the Summary tiles read (see listEnrolmentRows for the full row). */
export type ApprSummaryRow = Awaited<ReturnType<typeof listSummaryRows>>[number];

/**
 * The Summary's learner pass: the SAME rows as listEnrolmentRows({ ...scope, state: 'active' }) (carriers only, same
 * programme / type / tutor-reach filters, closed apprenticeships excluded, same order) but only the columns the tiles
 * need: no tutors JSON, e-mail, overdue-task or GLH subqueries. The per-row correlated subqueries of the list become
 * joins: the linked component (appr_enrolment_primary_unique → at most one, like the list's `limit 1`), the earliest
 * open review (DISTINCT ON, same order as the list's `order by scheduled_date, created_at limit 1`) and the unit counts
 * (own + the linked component's, which replaces the separate listLinkedUnitCounts call) from ONE grouped scan. The JSON
 * shapes are the list's json_build_object calls verbatim. Besides being cheaper, this keeps the plan under
 * jit_above_cost (the correlated form compiled JIT on every load). apprenticeship-summary-sql.test.ts proves the rows
 * equal listEnrolmentRows' on a real database.
 */
export async function listSummaryRows(scope: SummaryScope, client: DbOrTxClient = db) {
  const e = schema.apprEnrolment;
  const ownId = sql.raw('"appr_enrolment"."id"');
  const conditions: (SQL | undefined)[] = [eq(e.organizationId, scope.organizationId), isNull(e.primaryEnrolmentId)];
  if (scope.programmeId) {
    conditions.push(
      or(
        eq(e.programmeId, scope.programmeId),
        sql`exists (select 1 from appr_enrolment lc where lc.primary_enrolment_id = ${ownId} and lc.programme_id = ${scope.programmeId})`
      )
    );
  }
  if (scope.type) {
    conditions.push(
      or(
        eq(schema.apprProgramme.type, scope.type),
        sql`exists (select 1 from appr_enrolment lc join appr_programme lp on lp.id = lc.programme_id where lc.primary_enrolment_id = ${ownId} and lp.type = ${scope.type})`
      )
    );
  }
  conditions.push(openApprenticeshipSql('"appr_enrolment"."id"'));
  if (scope.restrictToTutorId) {
    conditions.push(
      tutorReachInSql('"appr_enrolment"."learner_id"', '"appr_enrolment"."programme_id"', scope.restrictToTutorId)
    );
  }

  // Units per CARRIER: own (the carrier's rows) and linked (its component's rows), one grouped pass over the org.
  const ue = alias(schema.apprEnrolment, 'ue');
  const eu = schema.apprEnrolmentUnit;
  const units = client
    .select({
      carrierId: sql<string>`coalesce(${ue.primaryEnrolmentId}, ${ue.id})`.as('carrier_id'),
      ownTotal: sql<number>`(count(*) filter (where ${ue.primaryEnrolmentId} is null))::int`.as('own_total'),
      ownComplete:
        sql<number>`(count(*) filter (where ${ue.primaryEnrolmentId} is null and ${eu.completedAt} is not null))::int`.as(
          'own_complete'
        ),
      linkedTotal: sql<number>`(count(*) filter (where ${ue.primaryEnrolmentId} is not null))::int`.as('linked_total'),
      linkedComplete:
        sql<number>`(count(*) filter (where ${ue.primaryEnrolmentId} is not null and ${eu.completedAt} is not null))::int`.as(
          'linked_complete'
        )
    })
    .from(eu)
    .innerJoin(ue, eq(ue.id, eu.enrolmentId))
    .where(eq(ue.organizationId, scope.organizationId))
    .groupBy(sql`1`)
    .as('su');

  // The linked component (a carrier has at most one) and its programme.
  const lc = alias(schema.apprEnrolment, 'slc');
  const lp = alias(schema.apprProgramme, 'slp');
  // The earliest open review per enrolment (the list's nextReviewOf rule).
  const r = schema.apprReview;
  const nr = client
    .selectDistinctOn([r.enrolmentId], {
      enrolmentId: r.enrolmentId,
      id: r.id,
      scheduledDate: r.scheduledDate,
      status: r.status
    })
    .from(r)
    .where(
      and(eq(r.organizationId, scope.organizationId), inArray(r.status, ['SCHEDULED', 'DRAFT', 'AWAITING_SIGNATURES']))
    )
    .orderBy(r.enrolmentId, asc(r.scheduledDate), asc(r.createdAt))
    .as('snr');

  return client
    .select({
      id: e.id,
      programmeId: e.programmeId,
      programmeTitle: schema.apprProgramme.title,
      linked: sql<ApprLinkedRowRef | null>`case when ${lc.id} is null or ${lp.id} is null then null else json_build_object('id', ${lc.id}, 'programmeId', ${lc.programmeId}, 'programmeTitle', ${lp.title},
  'programmeType', ${lp.type}, 'startDate', ${lc.startDate}, 'plannedEndDate', ${lc.plannedEndDate}, 'actualPct', ${lc.actualPct},
  'achievedAt', ${lc.achievedAt}, 'withdrawnAt', ${lc.withdrawnAt}) end`,
      learnerId: e.learnerId,
      learnerName: profileDisplayName,
      startDate: e.startDate,
      plannedEndDate: e.plannedEndDate,
      contractedHoursWeek: e.contractedHoursWeek,
      otjTargetMinutesOverride: e.otjTargetMinutesOverride,
      achievedAt: e.achievedAt,
      withdrawnAt: e.withdrawnAt,
      actualPct: e.actualPct,
      otjMinutes: e.otjMinutes,
      onboarding: onboardingCountsSql(),
      nextReview: sql<ApprNextReviewRef | null>`case when ${nr.id} is null then null else json_build_object('id', ${nr.id}, 'scheduledDate', ${nr.scheduledDate}, 'status', ${nr.status}) end`,
      unitsTotal: sql<number>`coalesce(${units.ownTotal}, 0)::int`,
      unitsComplete: sql<number>`coalesce(${units.ownComplete}, 0)::int`,
      linkedUnitsTotal: sql<number>`coalesce(${units.linkedTotal}, 0)::int`,
      linkedUnitsComplete: sql<number>`coalesce(${units.linkedComplete}, 0)::int`,
      gatewayItems: e.gatewayItems,
      gatewayPassedAt: e.gatewayPassedAt,
      epaBookedDate: e.epaBookedDate,
      epaResult: e.epaResult,
      epaResultDate: e.epaResultDate,
      gatewayChecklist: schema.apprProgramme.gatewayChecklist
    })
    .from(e)
    .innerJoin(schema.profile, eq(schema.profile.id, e.learnerId))
    .innerJoin(schema.apprProgramme, eq(schema.apprProgramme.id, e.programmeId))
    .leftJoin(lc, eq(lc.primaryEnrolmentId, e.id))
    .leftJoin(lp, eq(lp.id, lc.programmeId))
    .leftJoin(nr, eq(nr.enrolmentId, e.id))
    .leftJoin(units, eq(units.carrierId, e.id))
    .where(and(...conditions))
    .orderBy(asc(profileDisplayName));
}
