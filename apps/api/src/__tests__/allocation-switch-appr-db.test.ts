import { afterAll, describe, expect, it } from 'vitest';

// Switch tutor / Move learners × apprenticeships (Gecko). In Gecko the tutor_allocation row IS the apprentice's NAMED
// tutor, so moving it must (1) make the new tutor the named tutor and the old one not, and (2) clear the OLD tutor's
// unread appr.* alerts for the moved learner only. Proven against a REAL database inside a transaction that is always
// rolled back (FK checks are bypassed for the test rows only). Opt-in: set APPR_DB_TEST_URL (a LOCAL throwaway DB) —
// skipped otherwise.

const url = process.env.APPR_DB_TEST_URL;
const ROLLBACK = new Error('rollback');

describe.skipIf(!url)('switch/move keeps the named tutor and clears old appr alerts (real DB)', () => {
  let close: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await close?.();
  });

  it('moves the named tutor and clears only the moved learner alerts for the old tutor', async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = 'disable';
    const drizzle = await import('@cio/db/drizzle');
    const alloc = await import('@cio/db/queries/allocation');
    const comms = await import('@cio/db/queries/comms');
    const { sql } = drizzle;
    close = async () => {
      const client = (drizzle.db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
      await client?.end?.();
    };
    const uuid = () => crypto.randomUUID();
    const org = uuid();
    const [A, B, L1, L2, E1, E2, PROG] = [uuid(), uuid(), uuid(), uuid(), uuid(), uuid(), uuid()];

    await expect(
      drizzle.runInTransaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`insert into appr_enrolment (id, organization_id, learner_id, programme_id)
          values (${E1}, ${org}, ${L1}, ${PROG}), (${E2}, ${org}, ${L2}, ${PROG})`);
        await tx.execute(sql`insert into tutor_allocation (organization_id, tutor_id, learner_id)
          values (${org}, ${A}, ${L1}), (${org}, ${A}, ${L2})`);
        await tx.execute(sql`insert into notification (user_id, type, entity_type, entity_id) values
          (${A}, 'appr.otj.submitted', 'appr_enrolment', ${E1}),
          (${A}, 'appr.gateway.ready', 'appr_enrolment', ${E1}),
          (${A}, 'appr.otj.submitted', 'appr_enrolment', ${E2}),
          (${B}, 'appr.otj.submitted', 'appr_enrolment', ${E1})`);

        // Switch L1 only (what switchTutorForLearner runs).
        const res = await alloc.moveAllocationsTx(tx, {
          organizationId: org,
          fromTutorId: A,
          toTutorId: B,
          learnerIds: [L1],
          createdBy: A
        });
        expect(res.moved.map((m) => m.learnerId)).toEqual([L1]);
        const cleared = await comms.markTutorApprNotificationsReadForLearners(A, [L1], tx);
        expect(cleared).toBe(2);

        // Named tutor = allocation pair: B is it now, A is not; L2 untouched.
        const unread = (await tx.execute(
          sql`select user_id as u, entity_id as e, read_at is null as unread from notification order by 1, 2`
        )) as unknown as { rows?: { u: string; e: string; unread: boolean }[] } & {
          u: string;
          e: string;
          unread: boolean;
        }[];
        const rows = unread.rows ?? unread;
        expect(rows.find((r) => r.u === A && r.e === E2)?.unread).toBe(true);
        expect(rows.find((r) => r.u === B && r.e === E1)?.unread).toBe(true);
        expect(rows.filter((r) => r.u === A && r.e === E1).every((r) => r.unread === false)).toBe(true);
        const pair = (await tx.execute(
          sql`select tutor_id as t, learner_id as l from tutor_allocation where organization_id = ${org} order by 2`
        )) as unknown as { rows?: { t: string; l: string }[] } & { t: string; l: string }[];
        const alloced = (pair.rows ?? pair).map((r) => `${r.l}:${r.t}`);
        expect(alloced).toContain(`${L1}:${B}`);
        expect(alloced).not.toContain(`${L1}:${A}`);
        expect(alloced).toContain(`${L2}:${A}`);

        // Bulk move of everything left: L2 follows, no alert leaks.
        const all = await alloc.moveAllocationsTx(tx, {
          organizationId: org,
          fromTutorId: A,
          toTutorId: B,
          learnerIds: 'all',
          createdBy: A
        });
        expect(all.moved.map((m) => m.learnerId)).toEqual([L2]);
        expect(await comms.markTutorApprNotificationsReadForLearners(A, [L2], tx)).toBe(1);
        throw ROLLBACK;
      })
    ).rejects.toBe(ROLLBACK);
  }, 60_000);
});
