import { afterAll, describe, expect, it } from 'vitest';

// Gecko-only (owner decisions 6a / 8a / 9a) against a REAL database: the raw SQL and the queries that decide who the
// apprentice's NAMED tutor is must only ever see WHOLE-learner (scoped = false) links; protected named tutors are
// derived from active apprenticeships only; a withdrawn course (role 5) is not a regular course. Everything runs in a
// transaction that is always rolled back (FK checks bypassed for the test rows only). Opt-in: set APPR_DB_TEST_URL (a
// LOCAL throwaway DB with migration 0044 applied) — skipped otherwise.

const url = process.env.APPR_DB_TEST_URL;
const ROLLBACK = new Error('rollback');

describe.skipIf(!url)('scoped links are invisible to the apprenticeship (real DB)', () => {
  let close: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await close?.();
  });

  it('named-tutor SQL, protected tutors, unscopedOnly reads and countRegularCourses', async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = 'disable';
    const drizzle = await import('@cio/db/drizzle');
    const appr = await import('@cio/db/queries/apprenticeship');
    const alloc = await import('@cio/db/queries/allocation');
    const { sql } = drizzle;
    close = async () => {
      const client = (drizzle.db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
      await client?.end?.();
    };
    const uuid = () => crypto.randomUUID();
    const [org, NAMED, SCOPED, L, L2, PROG, E, G, C1, C2] = [
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid()
    ];

    const rows = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Record<string, unknown>[];

    await expect(
      drizzle.runInTransaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`insert into appr_enrolment (id, organization_id, learner_id, programme_id)
          values (${E}, ${org}, ${L}, ${PROG})`);
        await tx.execute(
          sql`insert into profile (id, fullname, username) values (${NAMED}, 'Named Tutor', ${'n' + NAMED}), (${SCOPED}, 'Scoped Tutor', ${'s' + SCOPED})`
        );
        await tx.execute(sql`insert into tutor_allocation (organization_id, tutor_id, learner_id, scoped)
          values (${org}, ${NAMED}, ${L}, false), (${org}, ${SCOPED}, ${L}, true)`);

        // 1) raw SQL fragments
        const probe = async (frag: ReturnType<typeof appr.tutorReachSql>) =>
          rows(
            await tx.execute(
              sql`select ${frag} as r from (select ${L}::uuid as learner_id, ${PROG}::uuid as programme_id, ${org}::uuid as organization_id) x`
            )
          )[0].r;
        expect(await probe(appr.tutorReachSql('x.learner_id', 'x.programme_id', NAMED))).toBe(true);
        expect(await probe(appr.tutorReachSql('x.learner_id', 'x.programme_id', SCOPED))).toBe(false);
        expect(await probe(appr.tutorReachInSql('x.learner_id', 'x.programme_id', NAMED))).toBe(true);
        expect(await probe(appr.tutorReachInSql('x.learner_id', 'x.programme_id', SCOPED))).toBe(false);
        // "no named tutor" is judged on whole-learner links only: the scoped tutor does not count as named.
        expect(
          rows(
            await tx.execute(
              sql`select ${appr.noTutorSql('x.learner_id', 'x.programme_id', 'x.organization_id')} as r from (select ${L}::uuid as learner_id, ${PROG}::uuid as programme_id, ${org}::uuid as organization_id) x`
            )
          )[0].r
        ).toBe(false);
        const onlyScoped = rows(
          await tx.execute(
            sql`select ${appr.noTutorSql('x.learner_id', 'x.programme_id', 'x.organization_id')} as r from (select ${L2}::uuid as learner_id, ${PROG}::uuid as programme_id, ${org}::uuid as organization_id) x`
          )
        )[0].r;
        expect(onlyScoped).toBe(true); // L2 has no links at all
        await tx.execute(
          sql`insert into tutor_allocation (organization_id, tutor_id, learner_id, scoped) values (${org}, ${SCOPED}, ${L2}, true)`
        );
        expect(
          rows(
            await tx.execute(
              sql`select ${appr.noTutorSql('x.learner_id', 'x.programme_id', 'x.organization_id')} as r from (select ${L2}::uuid as learner_id, ${PROG}::uuid as programme_id, ${org}::uuid as organization_id) x`
            )
          )[0].r
        ).toBe(true); // only a scoped link = still "no named tutor"
        const shown = rows(
          await tx.execute(
            sql`select ${appr.tutorsDisplaySql('x.learner_id', 'x.programme_id', 'x.organization_id')} as t from (select ${L}::uuid as learner_id, ${PROG}::uuid as programme_id, ${org}::uuid as organization_id) x`
          )
        )[0].t as { id: string; kind: string }[];
        expect(shown.map((t) => t.id)).toEqual([NAMED]);

        // 2) allocation reads that take no client run on the global connection (they cannot see this uncommitted
        // transaction), so here we only prove the new SQL EXECUTES against the migrated schema (scoped column exists).
        const unscoped = { unscopedOnly: true } as const;
        expect(await alloc.isTutorAllocatedToLearner(uuid(), uuid(), unscoped)).toBe(false);
        expect(await alloc.listTutorsForLearner(uuid(), undefined, unscoped)).toEqual([]);
        expect(await alloc.listTutorsForLearnerInOrg(uuid(), uuid(), unscoped)).toEqual([]);
        expect(await appr.getAllocationIdForPair(uuid(), uuid(), uuid())).toBeNull();

        // 3) protected named tutors = whole-learner links of a learner with an ACTIVE apprenticeship
        expect(await alloc.listProtectedNamedTutorIds(L, org, tx)).toEqual([NAMED]);
        expect(await alloc.listProtectedNamedTutorIds(L2, org, tx)).toEqual([]);
        await tx.execute(sql`update appr_enrolment set withdrawn_at = now() where id = ${E}`);
        expect(await alloc.listProtectedNamedTutorIds(L, org, tx)).toEqual([]); // a withdrawn apprenticeship protects nobody

        // 4) a withdrawn course (role 5) is not a regular course
        await tx.execute(sql`insert into "group" (id, name, organization_id) values (${G}, 'g', ${org})`);
        await tx.execute(
          sql`insert into course (id, title, description, group_id) values (${C1}, 'c1', 'd', ${G}), (${C2}, 'c2', 'd', ${G})`
        );
        await tx.execute(sql`insert into groupmember (group_id, profile_id, role_id) values (${G}, ${L}, 3)`);
        expect(await appr.countRegularCourses(org, L, tx)).toBe(2); // one group with two courses (join fan-out)
        await tx.execute(sql`update groupmember set role_id = 5 where group_id = ${G} and profile_id = ${L}`);
        expect(await appr.countRegularCourses(org, L, tx)).toBe(0);

        throw ROLLBACK;
      })
    ).rejects.toBe(ROLLBACK);
  });
});
