import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';

// Gecko Apprenticeships scalability audit D3-03 — a programme structure change must not recompute every enrolment inside
// its own transaction. Small programmes (≤ SYNC_RECOMPUTE_MAX) keep the old in-transaction recompute; larger ones commit
// first and are recomputed in background batches of RECOMPUTE_BATCH_SIZE, each its own short transaction, with the pair
// rows locked up front in the global id order. DB queries and recomputeEnrolment are mocked.

const t = vi.hoisted(() => ({
  seq: 0,
  open: new Set<number>(),
  committed: new Set<number>(),
  ids: [] as string[],
  linked: new Map<string, string>(),
  failFor: new Set<string>(),
  failTimes: new Map<string, number>()
}));

vi.mock('@cio/db/drizzle', () => ({
  runInTransaction: async (fn: (tx: unknown) => unknown) => {
    const tx = { txn: ++t.seq };
    t.open.add(tx.txn);
    try {
      const out = await fn(tx);
      t.committed.add(tx.txn);
      return out;
    } finally {
      t.open.delete(tx.txn);
    }
  }
}));
vi.mock('@cio/db/queries/apprenticeship', () => ({
  listEnrolmentIdsForProgramme: vi.fn(async () => [...t.ids]),
  getLinkedEnrolment: vi.fn(async (id: string) => (t.linked.has(id) ? { id: t.linked.get(id) } : null)),
  lockApprEnrolment: vi.fn(async (_tx: unknown, id: string) => ({ id, primaryEnrolmentId: null })),
  getApprUnitInProgramme: vi.fn(async () => ({ id: 'u1' })),
  updateApprUnit: vi.fn(async (id: string) => ({ id })),
  getApprCriterionInProgramme: vi.fn(async () => ({ id: 'c1', requiredCount: 1 })),
  updateApprCriterion: vi.fn(async (id: string) => ({ id }))
}));
vi.mock('@cio/db/audit', () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock('@api/services/apprenticeship/access', () => ({
  getProgrammeForActor: vi.fn(async () => ({ id: PROG, organizationId: 'org-1' })),
  requireAuthed: (a: unknown) => a
}));
vi.mock('@api/services/apprenticeship/progress', () => ({
  recomputeEnrolment: vi.fn(async (_tx: { txn: number }, id: string) => {
    const left = t.failTimes.get(id);
    if (left !== undefined && left > 0) {
      t.failTimes.set(id, left - 1);
      throw new Error(`boom ${id}`);
    }
    if (t.failFor.has(id)) throw new Error(`boom ${id}`);
    return null;
  })
}));

import * as q from '@cio/db/queries/apprenticeship';
import { recomputeEnrolment } from '@api/services/apprenticeship/progress';
import {
  RECOMPUTE_BATCH_SIZE,
  SYNC_RECOMPUTE_MAX,
  drainProgrammeRecomputes,
  scheduleProgrammeRecompute,
  updateCriterion,
  updateUnit
} from '@api/services/apprenticeship/programme';

const PROG = '11111111-1111-4111-8111-111111111111';
const admin = { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: 'org-1' } as Actor;
const makeIds = (n: number) => Array.from({ length: n }, (_, i) => `e-${String(i).padStart(4, '0')}`);
const recomputeCalls = () => vi.mocked(recomputeEnrolment).mock.calls as unknown as [{ txn: number }, string][];

beforeEach(async () => {
  await drainProgrammeRecomputes();
  vi.clearAllMocks();
  t.seq = 0;
  t.open.clear();
  t.committed.clear();
  t.linked.clear();
  t.failFor.clear();
  t.failTimes.clear();
});

describe('small programme (≤ SYNC_RECOMPUTE_MAX): recomputed in the same transaction, as before', () => {
  it('every enrolment is recomputed inside the structure transaction before the call returns', async () => {
    t.ids = makeIds(SYNC_RECOMPUTE_MAX);
    await updateCriterion(admin, PROG, 'q1', 'u1', 'c1', { requiredCount: 3 });
    const calls = recomputeCalls();
    expect(calls.map((c) => c[1])).toEqual(t.ids);
    expect(new Set(calls.map((c) => c[0].txn))).toEqual(new Set([1]));
    expect(t.seq).toBe(1); // no background transactions
  });

  it('an edit that does not affect progress recomputes nothing', async () => {
    t.ids = makeIds(5);
    await updateUnit(admin, PROG, 'q1', 'u1', { title: 'Renamed' });
    expect(recomputeEnrolment).not.toHaveBeenCalled();
    expect(q.listEnrolmentIdsForProgramme).not.toHaveBeenCalled();
  });
});

describe('large programme: commit first, then background batches', () => {
  it('nothing is recomputed in the structure tx; afterwards every enrolment once, 50 per short transaction', async () => {
    t.ids = makeIds(120);
    await updateUnit(admin, PROG, 'q1', 'u1', { glh: 40 });
    // The structure transaction (txn 1) has committed and recomputed nothing.
    expect(t.committed.has(1)).toBe(true);
    expect(recomputeCalls().filter((c) => c[0].txn === 1)).toHaveLength(0);

    await drainProgrammeRecomputes();
    const calls = recomputeCalls();
    expect(calls.map((c) => c[1])).toEqual(t.ids); // identical set and order, each exactly once
    const byTx = new Map<number, number>();
    for (const [tx] of calls) byTx.set(tx.txn, (byTx.get(tx.txn) ?? 0) + 1);
    expect([...byTx.values()]).toEqual([RECOMPUTE_BATCH_SIZE, RECOMPUTE_BATCH_SIZE, 20]);
    expect(byTx.has(1)).toBe(false);
    expect([...byTx.keys()].every((n) => t.committed.has(n))).toBe(true);
  });

  it('each batch locks its enrolments AND their linked halves up front, in ascending id order', async () => {
    t.ids = makeIds(30);
    t.linked.set('e-0005', 'a-linked'); // sorts before every e-*
    t.linked.set('e-0010', 'z-linked'); // sorts after every e-*
    await updateUnit(admin, PROG, 'q1', 'u1', { glh: 40 });
    await drainProgrammeRecomputes();
    const lockCalls = vi.mocked(q.lockApprEnrolment).mock.calls as unknown as [{ txn: number }, string][];
    const firstBatchTx = recomputeCalls()[0][0].txn;
    const upFront = lockCalls.filter((c) => c[0].txn === firstBatchTx).map((c) => c[1]);
    const expected = [...t.ids, 'a-linked', 'z-linked'].sort();
    expect(upFront).toEqual(expected);
    // All locks were taken before the first recompute of the batch.
    const firstRecomputeOrder = vi.mocked(recomputeEnrolment).mock.invocationCallOrder[0];
    const lastLockOrder = Math.max(...vi.mocked(q.lockApprEnrolment).mock.invocationCallOrder);
    expect(lastLockOrder).toBeLessThan(firstRecomputeOrder);
  });

  it('a failing batch is retried once, then logged; the other batches still run and the edit itself succeeds', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    t.ids = makeIds(150);
    t.failTimes.set('e-0010', 1); // batch 1 fails once, the retry succeeds
    t.failFor.add('e-0060'); // batch 2 fails both times
    await expect(updateUnit(admin, PROG, 'q1', 'u1', { glh: 40 })).resolves.toEqual({ id: 'u1' });
    await drainProgrammeRecomputes();
    const done = new Set(recomputeCalls().map((c) => c[1]));
    expect(done.has('e-0149')).toBe(true); // batch 3 ran
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(String(errSpy.mock.calls[0][0])).toContain('recompute batch of 50');
    errSpy.mockRestore();
  });

  it('requests for the same programme coalesce while a run is still queued', async () => {
    t.ids = makeIds(25);
    const runs = [scheduleProgrammeRecompute(PROG), scheduleProgrammeRecompute(PROG), scheduleProgrammeRecompute(PROG)];
    await Promise.all(runs);
    expect(q.listEnrolmentIdsForProgramme).toHaveBeenCalledTimes(1);
    expect(recomputeEnrolment).toHaveBeenCalledTimes(25);
  });
});
