import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';

// Learners table paging (scalability audit D1-01 / D3-01): the db layer reads the cheap columns of every matching row,
// planListPage filters / counts / ranks / pages them, and only the page's rows get the expensive columns. These tests
// prove the paged result is IDENTICAL (items, order, total, statusCounts) to the old "compute every row, then filter,
// sort and slice in memory" result, over a varied data set (linked pairs, withdrawn halves, null dates, equal names).

vi.mock('@cio/db/queries/apprenticeship', () => ({
  listLinkedUnitCounts: vi.fn(async () => new Map()),
  listEnrolmentRows: vi.fn(),
  getApprSettings: vi.fn(),
  countOnboardingTypes: vi.fn(async () => 1)
}));
vi.mock('@cio/db/queries/allocation', () => ({ getOrgMemberRoleId: vi.fn(async () => null) }));
vi.mock('@cio/db/audit', () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock('@cio/db/drizzle', () => ({ runInTransaction: (fn: (tx: unknown) => unknown) => fn({ tx: true }) }));
vi.mock('@api/services/apprenticeship/progress', () => ({
  todayIso: (now: Date = new Date()) => now.toISOString().slice(0, 10),
  recomputeEnrolment: vi.fn()
}));
vi.mock('@api/services/apprenticeship/onboarding', () => ({ ensureOnboardingTypes: vi.fn(async () => undefined) }));
vi.mock('@api/services/organization/users', () => ({ createOrgUser: vi.fn() }));
vi.mock('@api/services/organization/allocation', () => ({
  createTutorAllocation: vi.fn(),
  ensureNamedTutorLinkUnscoped: vi.fn(async () => ({ widened: false }))
}));

import * as q from '@cio/db/queries/apprenticeship';
import { listEnrolments, planListPage, STATUS_RANK } from '@api/services/apprenticeship/enrolment';
import { APPR_DEFAULT_SETTINGS, type ApprProgressStatus } from '@cio/utils/constants/apprenticeship';

const ORG = 'org-1';
const NOW = new Date('2026-06-15T10:00:00Z');
const TODAY = '2026-06-15';
const admin = { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG } as Actor;

// Deterministic PRNG so the data set is the same every run.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const KEY_FIELDS = [
  'id',
  'learnerName',
  'startDate',
  'plannedEndDate',
  'contractedHoursWeek',
  'otjTargetMinutesOverride',
  'actualPct',
  'otjMinutes',
  'withdrawnAt'
] as const;

type Row = Record<string, unknown> & { id: string; learnerName: string; linked: Record<string, unknown> | null };

function makeRows(n: number, seed: number): Row[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  const names = ['amy', 'Amy', 'Ben', 'bea', 'Zoë', 'zed', 'Émile', 'Xia', 'Yan', 'Cara', 'Dev', 'Eve'];
  const starts = [null, '2025-01-01', '2025-09-01', '2026-01-01', '2026-05-01', '2026-07-01'];
  const ends = [null, '2026-03-01', '2026-12-31', '2027-06-30', '2028-01-01'];
  const pcts = [null, 0, 5, 20, 40, 55, 70, 100];
  const rows: Row[] = [];
  for (let i = 0; i < n; i++) {
    const linked =
      r() < 0.35
        ? {
            id: `c-${i}`,
            programmeId: 'p-std',
            programmeTitle: 'Standard',
            programmeType: 'STANDARD',
            startDate: pick(starts),
            plannedEndDate: pick(ends),
            actualPct: pick(pcts),
            achievedAt: null,
            withdrawnAt: r() < 0.2 ? '2026-04-01T00:00:00Z' : null
          }
        : null;
    rows.push({
      id: `e-${String(i).padStart(4, '0')}`,
      programmeId: 'p-dip',
      programmeTitle: 'Diploma',
      programmeType: 'DIPLOMA',
      linked,
      learnerId: `l-${i}`,
      // Equal names on purpose (ties keep the db order, as before).
      learnerName: `${pick(names)} ${pick(['Smith', 'smith', 'Jones'])}`,
      learnerEmail: `l${i}@x.test`,
      startDate: pick(starts),
      plannedEndDate: pick(ends),
      contractedHoursWeek: pick([null, 20, 30, 37.5]),
      otjTargetMinutesOverride: pick([null, null, 6000]),
      achievedAt: null,
      withdrawnAt: r() < 0.15 ? '2026-03-01T00:00:00Z' : null,
      withdrawalReason: null,
      actualPct: pick(pcts),
      otjMinutes: pick([0, 120, 3000, 9000]),
      submittedCount: i % 4,
      acceptedCount: i % 3,
      referredCount: i % 2,
      tutors: [],
      onboarding: null,
      overdueTaskCount: i % 5,
      nextReview: i % 7 === 0 ? { id: `r-${i}`, scheduledDate: '2026-06-01', status: 'SCHEDULED' } : null,
      glhMinutes: 60 * (i % 9),
      glhTargetMinutes: i % 2 ? 6000 : null,
      unitsTotal: 4,
      unitsComplete: i % 5,
      gatewayItems: {},
      gatewayPassedAt: null,
      epaBookedDate: null,
      epaResult: null,
      epaResultDate: null,
      gatewayChecklist: null
    });
  }
  return rows;
}

/** What the lean SQL read returns for a row: only the cheap columns (+ the lean linked object). */
function leanKey(row: Row) {
  const key: Record<string, unknown> = {};
  for (const f of KEY_FIELDS) key[f] = row[f];
  const l = row.linked;
  key.linked = l
    ? { startDate: l.startDate, plannedEndDate: l.plannedEndDate, actualPct: l.actualPct, withdrawnAt: l.withdrawnAt }
    : null;
  return key;
}

let dataset: Row[] = [];

/** Simulates the real paged db read: lean keys → pick → full rows for the picked ids, in picked order. */
function honourPick() {
  vi.mocked(q.listEnrolmentRows).mockImplementation((async (scope: { pick?: (k: unknown[]) => unknown }) => {
    if (!scope.pick) return dataset;
    const ids = (await scope.pick(dataset.map(leanKey))) as string[];
    const byId = new Map(dataset.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id));
  }) as never);
}

/** The OLD algorithm: every row computed, counts before the status filter, filter, sort (stable on db order), slice. */
async function oldResult(query: { page: number; pageSize: number; status?: ApprProgressStatus; type?: 'BOTH' }) {
  // Every row's item, computed by the unchanged per-row code (one page holding everything, db reader ignores pick).
  vi.mocked(q.listEnrolmentRows).mockResolvedValue(dataset as never);
  const all = await listEnrolments(admin, { ...query, status: undefined, page: 1, pageSize: 100000 } as never, NOW);
  const order = new Map(dataset.map((r, i) => [r.id, i]));
  const computed = [...all.items].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const statusCounts: Record<ApprProgressStatus, number> = {
    ON_TARGET: 0,
    BEHIND: 0,
    CONCERN: 0,
    NOT_SET: 0,
    COMPLETE: 0
  };
  for (const c of computed) statusCounts[c.overall.status] += 1;
  const filtered = query.status ? computed.filter((c) => c.overall.status === query.status) : computed;
  filtered.sort(
    (x, y) =>
      STATUS_RANK[x.overall.status] - STATUS_RANK[y.overall.status] || x.learner.name.localeCompare(y.learner.name)
  );
  const start = (query.page - 1) * query.pageSize;
  return { items: filtered.slice(start, start + query.pageSize), total: filtered.length, statusCounts };
}

describe('learners table paging = the old in-memory result', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(q.getApprSettings).mockResolvedValue({ ...APPR_DEFAULT_SETTINGS });
    vi.mocked(q.listLinkedUnitCounts).mockImplementation((async (ids: string[]) => {
      return new Map(ids.map((id, i) => [id, { total: 3, complete: i % 4 }]));
    }) as never);
    dataset = makeRows(240, 42);
  });

  const statuses: (ApprProgressStatus | undefined)[] = [
    undefined,
    'CONCERN',
    'BEHIND',
    'NOT_SET',
    'ON_TARGET',
    'COMPLETE'
  ];
  for (const status of statuses) {
    for (const type of [undefined, 'BOTH'] as const) {
      it(`every page matches (status=${status ?? 'any'}, type=${type ?? 'any'})`, async () => {
        const pageSize = 25;
        const expectedAll = await oldResult({ page: 1, pageSize: 100000, status, type });
        const pages = Math.max(1, Math.ceil(expectedAll.total / pageSize)) + 1; // +1: a page past the end
        for (let page = 1; page <= pages; page++) {
          const query = { page, pageSize, status, type };
          const expected = await oldResult(query);
          honourPick();
          const got = await listEnrolments(admin, query as never, NOW);
          expect(got.items).toEqual(expected.items);
          expect(got.total).toBe(expected.total);
          expect(got.statusCounts).toEqual(expected.statusCounts);
          expect(got.page).toBe(page);
          expect(got.pageSize).toBe(pageSize);
        }
      });
    }
  }

  it('fetches the expensive columns for the page rows only, and linked unit counts for those only', async () => {
    honourPick();
    const res = await listEnrolments(admin, { page: 2, pageSize: 10 } as never, NOW);
    expect(res.items).toHaveLength(10);
    const scope = vi.mocked(q.listEnrolmentRows).mock.calls[0]![0];
    expect(typeof scope.pick).toBe('function');
    expect(q.listEnrolmentRows).toHaveBeenCalledTimes(1);
    const unitIds = vi.mocked(q.listLinkedUnitCounts).mock.calls[0]![0];
    const pageIds = new Set(res.items.map((i) => i.id));
    expect(unitIds.every((id) => pageIds.has(id))).toBe(true);
    expect(unitIds.length).toBe(res.items.filter((i) => i.linked).length);
  });

  it('keeps the scope (filters + tutor reach) on the paged read', async () => {
    honourPick();
    const tutor = { ...admin, role: 'TUTOR', userId: 'u-tutor' } as Actor;
    await listEnrolments(
      tutor,
      { page: 1, pageSize: 25, programmeId: 'p-dip', search: 'amy', noTutor: true, onboarding: 'incomplete' } as never,
      NOW
    );
    expect(vi.mocked(q.listEnrolmentRows).mock.calls[0]![0]).toMatchObject({
      organizationId: ORG,
      programmeId: 'p-dip',
      search: 'amy',
      noTutor: true,
      onboardingIncomplete: true,
      restrictToTutorId: 'u-tutor',
      today: TODAY
    });
  });

  it('planListPage: counts before the status filter, attention-first order, slice', () => {
    const keys = makeRows(60, 7).map(leanKey) as never[];
    const all = planListPage(keys, { page: 1, pageSize: 1000 }, APPR_DEFAULT_SETTINGS, TODAY);
    expect(all.total).toBe(60);
    expect(Object.values(all.statusCounts).reduce((a, b) => a + b, 0)).toBe(60);
    // The data set exercises several statuses (not one bucket).
    expect(Object.values(all.statusCounts).filter((n) => n > 0).length).toBeGreaterThanOrEqual(3);
    const concern = planListPage(keys, { page: 1, pageSize: 1000, status: 'CONCERN' }, APPR_DEFAULT_SETTINGS, TODAY);
    expect(concern.total).toBe(all.statusCounts.CONCERN);
    expect(concern.statusCounts).toEqual(all.statusCounts);
    const p2 = planListPage(keys, { page: 2, pageSize: 7 }, APPR_DEFAULT_SETTINGS, TODAY);
    expect(p2.pageIds).toEqual(all.pageIds.slice(7, 14));
  });
});
