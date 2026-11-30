import { afterAll, describe, expect, it } from 'vitest';

// Gecko Apprenticeships scalability audit D4-5 — the OTJ queue is now paged in SQL. Proves against a REAL database that
// concatenating the server pages gives exactly the old unpaged list (same rows, same order) and that the count equals
// it. Opt-in: set APPR_DB_TEST_URL (e.g. the seeded local gecko_audit DB) — skipped otherwise. Read-only.

const url = process.env.APPR_DB_TEST_URL;

describe.skipIf(!url)('OTJ queue paging equals the unpaged query (real DB)', () => {
  let close: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await close?.();
  });

  it('pages concatenate to the full list and the count matches, for admin and tutor scopes', async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = 'disable';
    const drizzle = await import('@cio/db/drizzle');
    const q = await import('@cio/db/queries/apprenticeship');
    const { sql } = drizzle;
    close = async () => {
      const client = (drizzle.db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
      await client?.end?.();
    };

    const orgs = (await drizzle.db.execute(
      sql`select organization_id as org, count(*)::int as n from appr_otj_log group by 1 order by 2 desc limit 1`
    )) as unknown as { rows?: { org: string }[] } & { org: string }[];
    const orgRows = (orgs.rows ?? orgs) as { org: string }[];
    if (orgRows.length === 0) return;
    const org = orgRows[0].org;
    const tutors = (await drizzle.db
      .execute(sql`select tutor_id as id from appr_programme_tutor limit 1`)
      .catch(() => ({ rows: [] }))) as unknown as { rows?: { id: string }[] };
    const scopes = [
      { organizationId: org, status: 'SUBMITTED' },
      { organizationId: org, status: 'VALIDATED' },
      ...(tutors.rows?.[0] ? [{ organizationId: org, status: 'SUBMITTED', restrictToTutorId: tutors.rows[0].id }] : [])
    ];

    for (const scope of scopes) {
      const total = await q.countOtjLogQueue(scope);
      // Reference = one unbounded query in the same order (the old list, without its cap).
      const all = await q.listOtjLogQueue(scope, undefined, { limit: Math.max(total, 1), offset: 0 });
      expect(all.length).toBe(total);
      // The old default (no paging argument) is still the first OTJ_QUEUE_CAP rows.
      const legacy = await q.listOtjLogQueue(scope);
      expect(legacy.map((r) => r.id)).toEqual(all.slice(0, q.OTJ_QUEUE_CAP).map((r) => r.id));

      const pageSize = 100;
      const maxPages = Math.min(Math.ceil(total / pageSize), 40); // cap the work on huge seeds
      const paged: string[] = [];
      for (let p = 0; p < maxPages; p++) {
        const rows = await q.listOtjLogQueue(scope, undefined, { limit: pageSize, offset: p * pageSize });
        paged.push(...rows.map((r) => r.id));
      }
      expect(paged).toEqual(all.slice(0, maxPages * pageSize).map((r) => r.id));
      expect(new Set(paged).size).toBe(paged.length);
    }
  }, 120_000);
});
