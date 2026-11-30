import { describe, expect, it } from 'vitest';

// Gecko Apprenticeships — SQL equality proof for the summary / To mark / resources scalability rewrite (audit D1-02,
// D1-03, D1-05, D1-07, D2-4, D3-04, D3-05). Runs against a REAL database and is skipped unless APPR_SQL_EQ=1 (read-only
// except ensureOnboardingTypes, which only seeds an org that has no onboarding types). Point it at the seeded audit DB:
//   APPR_SQL_EQ=1 DATABASE_URL=postgres://…/gecko_audit DATABASE_SSL=disable npx vitest run src/__tests__/apprenticeship-summary-sql.test.ts
// It proves, for org / tutor / programme / type scopes:
//   - the set-based closed rule (openApprenticeship*Sql) keeps exactly the rows the correlated rule kept;
//   - listSummaryRows returns the same rows, order and tile inputs as listEnrolmentRows (+ listLinkedUnitCounts);
//   - listToMark / listOverdueTasksByType without the window count return the same page and total as the window form;
//   - summary.toMark == To mark list total == /summary/to-mark-count, summary learner counts == learners-list counts;
//   - the grouped resource evidence count equals the per-resource count.

const RUN = process.env.APPR_SQL_EQ === '1';

describe.skipIf(!RUN)('apprenticeship summary / To mark SQL equality (real DB)', async () => {
  if (!RUN) return;
  const { db, sql, and, asc, eq, lt, ne, or } = await import('@cio/db/drizzle');
  const schema = await import('@cio/db/schema');
  const q = await import('@cio/db/queries/apprenticeship');
  const { apprenticeshipClosedByLearnerSql, apprenticeshipClosedSql } = await import(
    '@cio/db/queries/apprenticeship/withdrawn'
  );
  const { tutorReachSql, tutorsDisplaySql } = await import('@cio/db/queries/apprenticeship/tutors');
  const { getSummary, getToMarkCount } = await import('@api/services/apprenticeship/summary');
  const { listEnrolments } = await import('@api/services/apprenticeship/enrolment');
  const { listToMarkQueue } = await import('@api/services/apprenticeship/evidence');
  const { ZEnrolmentListQuery } = await import('@cio/utils/validation/apprenticeship');

  const rowsOf = <T>(res: unknown) => (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as T[];
  const [orgRow] = rowsOf<{ organization_id: string }>(
    await db.execute(
      sql`select organization_id from appr_enrolment group by organization_id order by count(*) desc limit 1`
    )
  );
  const ORG = orgRow!.organization_id;
  const [tutorRow] = rowsOf<{ tutor_id: string }>(
    await db.execute(
      sql`select ta.tutor_id from tutor_allocation ta where ta.organization_id = ${ORG} group by ta.tutor_id order by count(*) desc limit 1`
    )
  );
  const [ptRow] = rowsOf<{ tutor_id: string }>(
    await db.execute(
      sql`select tutor_id from appr_programme_tutor where organization_id = ${ORG} group by tutor_id order by count(*) desc limit 1`
    )
  );
  const [progRow] = rowsOf<{ id: string }>(
    await db.execute(
      sql`select e.programme_id as id from appr_enrolment e where e.organization_id = ${ORG} and e.primary_enrolment_id is not null group by 1 order by count(*) desc limit 1`
    )
  );
  const TUTOR = tutorRow?.tutor_id ?? ptRow?.tutor_id;
  const PROG = progRow?.id;
  const today = new Date().toISOString().slice(0, 10);

  const scopes: { name: string; scope: Parameters<typeof q.countEvidenceByStatus>[0] }[] = [
    { name: 'org', scope: { organizationId: ORG } },
    { name: 'tutor', scope: { organizationId: ORG, restrictToTutorId: TUTOR } },
    { name: 'programme tutor', scope: { organizationId: ORG, restrictToTutorId: ptRow?.tutor_id } },
    { name: 'programme', scope: { organizationId: ORG, programmeId: PROG } },
    { name: 'type STANDARD', scope: { organizationId: ORG, type: 'STANDARD' } },
    { name: 'type DIPLOMA + tutor', scope: { organizationId: ORG, type: 'DIPLOMA', restrictToTutorId: TUTOR } }
  ];

  const typeSql = (col: string, type: string) =>
    sql`exists (select 1 from appr_programme tp where tp.id = ${sql.raw(col)} and tp.type = ${type})`;

  // ── Legacy (pre-rewrite) forms, built from the untouched correlated closed rule ──
  async function legacyEvidenceByStatus(scope: (typeof scopes)[number]['scope']) {
    const ev = schema.apprEvidence;
    const c = [eq(ev.organizationId, scope.organizationId)];
    if (scope.programmeId) c.push(eq(ev.programmeId, scope.programmeId));
    if (scope.type) c.push(typeSql('"appr_evidence"."programme_id"', scope.type));
    c.push(
      sql`not (${apprenticeshipClosedByLearnerSql('"appr_evidence"."learner_id"', '"appr_evidence"."programme_id"')})`
    );
    if (scope.restrictToTutorId) {
      c.push(tutorReachSql('"appr_evidence"."learner_id"', '"appr_evidence"."programme_id"', scope.restrictToTutorId));
    }
    const rows = await db
      .select({ status: ev.status, n: sql<number>`count(*)::int` })
      .from(ev)
      .where(and(...c))
      .groupBy(ev.status);
    return new Map(rows.map((r) => [r.status, r.n]));
  }
  async function legacyTasksByStatus(scope: (typeof scopes)[number]['scope']) {
    const t = schema.apprTask;
    const c = [eq(t.organizationId, scope.organizationId)];
    if (scope.programmeId) c.push(eq(t.programmeId, scope.programmeId));
    if (scope.type) c.push(typeSql('"appr_task"."programme_id"', scope.type));
    c.push(sql`not (${apprenticeshipClosedSql('"appr_task"."enrolment_id"')})`);
    if (scope.restrictToTutorId) {
      c.push(tutorReachSql('"appr_task"."learner_id"', '"appr_task"."programme_id"', scope.restrictToTutorId));
    }
    const rows = await db
      .select({ status: t.status, n: sql<number>`count(*)::int` })
      .from(t)
      .where(and(...c))
      .groupBy(t.status);
    return new Map(rows.map((r) => [r.status, r.n]));
  }
  async function legacyIqaOpen(scope: (typeof scopes)[number]['scope']) {
    const s = schema.apprIqaSample;
    const c = [eq(s.organizationId, scope.organizationId)];
    if (scope.restrictToTutorId) c.push(eq(s.assessorId, scope.restrictToTutorId));
    if (scope.programmeId) {
      c.push(
        sql`exists (select 1 from appr_enrolment ie where ie.id = ${sql.raw('"appr_iqa_sample"."enrolment_id"')} and ie.programme_id = ${scope.programmeId})`
      );
    }
    c.push(sql`not (${apprenticeshipClosedSql('"appr_iqa_sample"."enrolment_id"')})`);
    if (scope.type) {
      c.push(
        sql`exists (select 1 from appr_enrolment ie join appr_programme ip on ip.id = ie.programme_id where ie.id = ${sql.raw('"appr_iqa_sample"."enrolment_id"')} and ip.type = ${scope.type})`
      );
    }
    const [row] = await db
      .select({
        pending: sql<number>`count(*) filter (where ${s.outcome} = 'PENDING')::int`,
        awaitingAck: sql<number>`count(*) filter (where ${s.outcome} <> 'PENDING' and ${s.acknowledgedAt} is null)::int`
      })
      .from(s)
      .where(and(...c));
    return { pending: row?.pending ?? 0, awaitingAck: row?.awaitingAck ?? 0 };
  }
  async function legacyOverdue(scope: (typeof scopes)[number]['scope'], page: { limit: number; offset: number }) {
    const t = schema.apprTask;
    const c = [eq(t.organizationId, scope.organizationId), lt(t.dueDate, today), ne(t.status, 'COMPLETE')];
    if (scope.programmeId) c.push(eq(t.programmeId, scope.programmeId));
    if (scope.type) c.push(eq(schema.apprProgramme.type, scope.type));
    c.push(sql`not (${apprenticeshipClosedSql('"appr_task"."enrolment_id"')})`);
    if (scope.restrictToTutorId) {
      c.push(tutorReachSql('"appr_task"."learner_id"', '"appr_task"."programme_id"', scope.restrictToTutorId));
    }
    return db
      .select({ id: t.id, total: sql<number>`count(*) over()::int` })
      .from(t)
      .innerJoin(schema.profile, eq(schema.profile.id, t.learnerId))
      .innerJoin(schema.apprProgramme, eq(schema.apprProgramme.id, t.programmeId))
      .where(and(...c))
      .orderBy(asc(t.dueDate), asc(t.id))
      .limit(page.limit)
      .offset(page.offset);
  }
  async function legacyToMark(
    scope: { organizationId: string; programmeId?: string; restrictToTutorId?: string },
    page: { limit: number; offset: number }
  ) {
    const ev = schema.apprEvidence;
    const c = [
      eq(ev.organizationId, scope.organizationId),
      eq(ev.status, 'SUBMITTED'),
      sql`not (${apprenticeshipClosedByLearnerSql('"appr_evidence"."learner_id"', '"appr_evidence"."programme_id"')})`
    ];
    if (scope.programmeId) {
      c.push(
        or(
          eq(ev.programmeId, scope.programmeId),
          sql`exists (select 1 from appr_evidence_criterion mc join appr_criterion mcr on mcr.id = mc.criterion_id
          join appr_unit mu on mu.id = mcr.unit_id join appr_qualification mq on mq.id = mu.qualification_id
          where mc.evidence_id = ${ev.id} and mq.programme_id = ${scope.programmeId})`
        )!
      );
    }
    if (scope.restrictToTutorId) {
      c.push(tutorReachSql('"appr_evidence"."learner_id"', '"appr_evidence"."programme_id"', scope.restrictToTutorId));
    }
    return db
      .select({
        id: ev.id,
        tutors: tutorsDisplaySql(
          '"appr_evidence"."learner_id"',
          '"appr_evidence"."programme_id"',
          '"appr_evidence"."organization_id"'
        ),
        total: sql<number>`count(*) over()::int`
      })
      .from(ev)
      .innerJoin(schema.profile, eq(schema.profile.id, ev.learnerId))
      .innerJoin(schema.apprProgramme, eq(schema.apprProgramme.id, ev.programmeId))
      .leftJoin(
        schema.apprEvidenceType,
        and(eq(schema.apprEvidenceType.organizationId, ev.organizationId), eq(schema.apprEvidenceType.key, ev.typeKey))
      )
      .where(and(...c))
      .orderBy(asc(ev.createdAt), asc(ev.id))
      .limit(page.limit)
      .offset(page.offset);
  }

  it('fixture has data (org, tutor, linked programme)', () => {
    expect(ORG).toBeTruthy();
    expect(TUTOR).toBeTruthy();
    expect(PROG).toBeTruthy();
  });

  it.each(scopes)('$name: evidence / task / IQA counts equal the correlated closed rule', async ({ scope }) => {
    expect(await q.countEvidenceByStatus(scope)).toEqual(await legacyEvidenceByStatus(scope));
    expect(await q.countTasksByStatus(scope)).toEqual(await legacyTasksByStatus(scope));
    const iqaScope = {
      organizationId: scope.organizationId,
      programmeId: scope.programmeId,
      type: scope.type,
      assessorId: scope.restrictToTutorId
    };
    expect(await q.countIqaOpen(iqaScope)).toEqual(await legacyIqaOpen(scope));
    expect(await q.countSubmittedEvidence(scope)).toBe((await q.countEvidenceByStatus(scope)).get('SUBMITTED') ?? 0);
  });

  it.each(scopes)('$name: overdue tasks page + total equal the window form', async ({ scope }) => {
    for (const page of [
      { limit: 10, offset: 0 },
      { limit: 10, offset: 40 },
      { limit: 100000, offset: 0 }
    ]) {
      const now = await q.listOverdueTasksByType(scope, today, page);
      const old = await legacyOverdue(scope, page);
      expect(now.map((r) => r.id)).toEqual(old.map((r) => r.id));
      expect(now[0]?.total ?? 0).toBe(old[0]?.total ?? 0);
      expect(new Set(now.map((r) => r.total)).size).toBeLessThanOrEqual(1);
    }
    if (!scope.type) {
      // The summary now uses listOverdueTasksByType for the untyped case too: same rows/total as listOverdueTasks.
      const page = { limit: 10, offset: 0 };
      const a = await q.listOverdueTasksByType(scope, today, page);
      const b = await q.listOverdueTasks(scope, today, page);
      expect(a.map((r) => [r.id, r.title, r.dueDate, r.learnerName, r.programmeTitle])).toEqual(
        b.map((r) => [r.id, r.title, r.dueDate, r.learnerName, r.programmeTitle])
      );
      expect(a[0]?.total ?? 0).toBe(b[0]?.total ?? 0);
    }
  });

  it.each(scopes)('$name: listSummaryRows == listEnrolmentRows (active) for every tile input', async ({ scope }) => {
    const [slim, full] = await Promise.all([
      q.listSummaryRows(scope),
      q.listEnrolmentRows({ ...scope, state: 'active', today })
    ]);
    expect(slim.length).toBe(full.length);
    // Same order (by display name); ties may come back in either order from two different plans.
    expect(slim.map((r) => r.learnerName)).toEqual(full.map((r) => r.learnerName));
    const linkedUnits = await q.listLinkedUnitCounts(full.filter((r) => r.linked).map((r) => r.id));
    const byId = new Map(slim.map((r) => [r.id, r]));
    const keys = [
      'programmeId',
      'programmeTitle',
      'linked',
      'learnerId',
      'learnerName',
      'startDate',
      'plannedEndDate',
      'contractedHoursWeek',
      'otjTargetMinutesOverride',
      'achievedAt',
      'withdrawnAt',
      'actualPct',
      'otjMinutes',
      'onboarding',
      'nextReview',
      'unitsTotal',
      'unitsComplete',
      'gatewayItems',
      'gatewayPassedAt',
      'epaBookedDate',
      'epaResult',
      'epaResultDate',
      'gatewayChecklist'
    ] as const;
    for (const f of full) {
      const s = byId.get(f.id);
      expect(s, f.id).toBeTruthy();
      for (const k of keys) expect([f.id, k, s![k]]).toEqual([f.id, k, (f as Record<string, unknown>)[k]]);
      if (f.linked) {
        const lu = linkedUnits.get(f.id);
        expect([f.id, s!.linkedUnitsTotal, s!.linkedUnitsComplete]).toEqual([f.id, lu?.total ?? 0, lu?.complete ?? 0]);
      }
    }
  });

  it.each([
    { name: 'org', scope: { organizationId: '' } },
    { name: 'tutor', scope: { organizationId: '', restrictToTutorId: 'T' } },
    { name: 'programme', scope: { organizationId: '', programmeId: 'P' } }
  ])('$name: To mark pages + total equal the window form', async ({ scope: raw }) => {
    const scope = {
      organizationId: ORG,
      restrictToTutorId: raw.restrictToTutorId ? TUTOR : undefined,
      programmeId: raw.programmeId ? PROG : undefined
    };
    const total = (await legacyToMark(scope, { limit: 1, offset: 0 }))[0]?.total ?? 0;
    expect(total).toBeGreaterThan(0);
    const lastFull = Math.max(0, Math.floor((total - 1) / 25) * 25);
    for (const page of [
      { limit: 25, offset: 0 },
      { limit: 25, offset: 25 },
      { limit: 25, offset: lastFull },
      { limit: 25, offset: total },
      { limit: 100, offset: Math.max(0, total - 30) }
    ]) {
      const [now, old] = await Promise.all([q.listToMark(scope, page), legacyToMark(scope, page)]);
      expect(now.map((r) => r.id)).toEqual(old.map((r) => r.id));
      expect(now.map((r) => r.tutors)).toEqual(old.map((r) => r.tutors));
      expect(now.map((r) => r.total)).toEqual(old.map((r) => r.total));
    }
  });

  it('summary == learners list == To mark list == to-mark-count, for an admin and a tutor', async () => {
    const admin = { authenticated: true, userId: TUTOR!, role: 'ADMIN', status: 'ACTIVE', orgId: ORG } as never;
    const tutor = { authenticated: true, userId: TUTOR!, role: 'TUTOR', status: 'ACTIVE', orgId: ORG } as never;
    for (const actor of [admin, tutor]) {
      for (const sq of [{}, { type: 'STANDARD' as const }, { programmeId: PROG }]) {
        const summary = await getSummary(actor, sq);
        const list = await listEnrolments(actor, ZEnrolmentListQuery.parse({ ...sq, page: 1, pageSize: 25 }));
        expect(summary.learners.total).toBe(list.total);
        expect(summary.learners.byStatus).toEqual(list.statusCounts);
        if (!('type' in sq) && !('programmeId' in sq)) {
          const queue = await listToMarkQueue(actor, { page: 1, pageSize: 25 });
          expect(summary.toMark).toBe(queue.total);
          expect((await getToMarkCount(actor)).count).toBe(summary.toMark);
        }
      }
    }
  });

  it('grouped resource evidence counts == per-resource counts', async () => {
    const res = rowsOf<{ id: string }>(
      await db.execute(
        sql`(select r.id from appr_resource r where r.organization_id = ${ORG} limit 50)
            union (select resource_id from appr_evidence where resource_id is not null group by resource_id limit 20)`
      )
    );
    const ids = res.map((r) => r.id);
    const grouped = await q.countEvidenceForResources(ids);
    for (const id of ids) expect([id, grouped.get(id)]).toEqual([id, await q.countEvidenceForResource(id)]);
  });
});
