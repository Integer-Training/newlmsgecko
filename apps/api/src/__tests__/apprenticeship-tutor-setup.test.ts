import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';

// Gecko Apprenticeships — Apprenticeships › Tutors tab: the tutor list, a programme's tutors, assignable learners.
// Admin only, org-scoped; every tutor id must be a TUTOR of the acting org.

vi.mock('@cio/db/queries/apprenticeship', () => ({
  isProgrammeTutor: vi.fn(async () => false),
  isProgrammeTutorOfLinked: vi.fn(async () => false),
  getApprEnrolment: vi.fn(),
  getEnrolmentOverview: vi.fn(async () => null),
  listTutorsForProgramme: vi.fn(async () => [{ id: 'u-t1', name: 'Tina' }]),
  listProgrammeIdsForTutor: vi.fn(async () => []),
  listProgrammeOptions: vi.fn(async () => []),
  filterProgrammeIdsInOrg: vi.fn(async (org: string, ids: string[]) => (org === 'org-1' ? ids : [])),
  setProgrammesForTutor: vi.fn(async () => undefined),
  setTutorsForProgramme: vi.fn(async () => undefined),
  getAllocationIdForPair: vi.fn(async () => null),
  listTutorsWithApprenticeships: vi.fn(async () => [
    { id: 'u-t1', name: 'Tina', email: 't@x.test', programmes: [{ id: 'p1', name: 'Care L5' }], learnerCount: 3 }
  ]),
  listAssignableEnrolments: vi.fn(async () => [
    {
      enrolmentId: 'e1',
      learnerId: 'l1',
      learnerName: 'Has',
      programmeId: 'p1',
      programmeTitle: 'P',
      hasNamedTutor: true
    },
    {
      enrolmentId: 'e2',
      learnerId: 'l2',
      learnerName: 'None',
      programmeId: 'p1',
      programmeTitle: 'P',
      hasNamedTutor: false
    }
  ])
}));
vi.mock('@cio/db/queries/allocation', () => ({
  getOrgMemberRoleId: vi.fn(async () => 2)
}));
vi.mock('@api/services/organization/allocation', () => ({
  createTutorAllocation: vi.fn(),
  ensureNamedTutorLinkUnscoped: vi.fn(),
  removeTutorAllocation: vi.fn()
}));
vi.mock('@cio/db/audit', () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock('@cio/db/drizzle', () => ({ runInTransaction: (fn: (tx: unknown) => unknown) => fn({ tx: true }) }));

import * as q from '@cio/db/queries/apprenticeship';
import { getOrgMemberRoleId } from '@cio/db/queries/allocation';
import {
  listApprTutors,
  listAssignableLearners,
  getProgrammeTutors,
  setProgrammeTutors
} from '@api/services/apprenticeship/tutors';
import { AppError } from '@api/utils/errors';
import { ZProgrammeTutorsPut } from '@cio/utils/validation/apprenticeship';

const ORG = 'org-1';
const PROG = '11111111-1111-4111-8111-111111111111';
const T1 = '55555555-5555-4555-8555-555555555555';
const T2 = '55555555-5555-4555-8555-666666666666';

const admin = { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG } as Actor;
const tutor = { ...admin, userId: 'u-tutor', role: 'TUTOR' } as Actor;
const learner = { ...admin, userId: 'u-l', role: 'LEARNER' } as Actor;
const otherOrgAdmin = { ...admin, orgId: 'org-2' } as Actor;

async function status(p: Promise<unknown>) {
  try {
    await p;
    return 200;
  } catch (e) {
    return e instanceof AppError ? e.statusCode : 500;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOrgMemberRoleId).mockResolvedValue(2);
});

describe('GET tutors', () => {
  it('returns the tutor rows with programmes and learner counts, scoped to the actor org', async () => {
    const rows = await listApprTutors(admin);
    expect(rows).toEqual([
      { id: 'u-t1', name: 'Tina', email: 't@x.test', programmes: [{ id: 'p1', name: 'Care L5' }], learnerCount: 3 }
    ]);
    expect(q.listTutorsWithApprenticeships).toHaveBeenCalledWith(ORG);
  });

  it('is admin only', async () => {
    expect(await status(listApprTutors(tutor))).toBe(403);
    expect(await status(listApprTutors(learner))).toBe(403);
    expect(await status(listApprTutors({ authenticated: false } as Actor))).not.toBe(200);
  });
});

describe('programme tutors', () => {
  it('lists a programme tutors (admin) and 404s a programme of another org', async () => {
    expect((await getProgrammeTutors(admin, PROG)).tutors).toHaveLength(1);
    expect(await status(getProgrammeTutors(otherOrgAdmin, PROG))).toBe(404);
    expect(await status(getProgrammeTutors(tutor, PROG))).toBe(403);
  });

  it('rejects a user who is not a TUTOR of the org (learner, admin, other org)', async () => {
    vi.mocked(getOrgMemberRoleId).mockResolvedValue(3);
    expect(await status(setProgrammeTutors(admin, PROG, [T1]))).toBe(400);
    vi.mocked(getOrgMemberRoleId).mockResolvedValue(1);
    expect(await status(setProgrammeTutors(admin, PROG, [T1]))).toBe(400);
    vi.mocked(getOrgMemberRoleId).mockResolvedValue(undefined as never);
    expect(await status(setProgrammeTutors(admin, PROG, [T1]))).toBe(400);
    expect(q.setTutorsForProgramme).not.toHaveBeenCalled();
    // The role lookup is made against the ACTING org, never a client-supplied one.
    expect(getOrgMemberRoleId).toHaveBeenCalledWith(ORG, T1);
  });

  it('rejects a programme of another org and a non-admin', async () => {
    expect(await status(setProgrammeTutors(otherOrgAdmin, PROG, [T1]))).toBe(404);
    expect(await status(setProgrammeTutors(tutor, PROG, [T1]))).toBe(403);
    expect(q.setTutorsForProgramme).not.toHaveBeenCalled();
  });

  it('sets the exact list and is idempotent (same call twice, same writes, dedup at the schema)', async () => {
    const body = ZProgrammeTutorsPut.parse({ tutorIds: [T1, T2, T1] });
    expect(body.tutorIds).toEqual([T1, T2]);
    await setProgrammeTutors(admin, PROG, body.tutorIds);
    await setProgrammeTutors(admin, PROG, body.tutorIds);
    expect(q.setTutorsForProgramme).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(q.setTutorsForProgramme).mock.calls) {
      expect(call.slice(0, 4)).toEqual([ORG, PROG, [T1, T2], 'u-admin']);
    }
  });

  it('an empty list clears the programme tutors', async () => {
    await setProgrammeTutors(admin, PROG, []);
    expect(q.setTutorsForProgramme).toHaveBeenCalledWith(ORG, PROG, [], 'u-admin', expect.anything());
  });
});

describe('assignable learners', () => {
  it('lists learners without a named tutor first and ignores programmes of other orgs', async () => {
    const rows = await listAssignableLearners(admin, [PROG]);
    expect(rows.map((r) => r.enrolmentId)).toEqual(['e2', 'e1']);
    await listAssignableLearners(otherOrgAdmin, [PROG]);
    expect(q.listAssignableEnrolments).toHaveBeenLastCalledWith('org-2', []);
    expect(await status(listAssignableLearners(tutor, [PROG]))).toBe(403);
  });
});
