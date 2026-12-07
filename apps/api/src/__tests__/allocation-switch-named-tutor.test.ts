import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';

// Gecko-only (owner decision 6a): in Gecko the allocated tutor is also the apprentice's NAMED tutor, so "switch the
// tutor for ONE course" is refused (409, readable message, nothing written) when the outgoing tutor is a named tutor of
// the learner. Switching the whole learner, or a course tutor that is not named, is unchanged. DB layer mocked.

vi.mock('@cio/db/queries/allocation', () => ({
  getOrgMemberRoleAndStatus: vi.fn(),
  getOrgMemberRoleId: vi.fn(),
  listEnrolledCourseIds: vi.fn(),
  listProtectedNamedTutorIds: vi.fn(),
  moveAllocationsTx: vi.fn(),
  switchCourseAllocationTx: vi.fn()
}));
vi.mock('@cio/db/queries/comms', () => ({
  archiveThreadForPair: vi.fn(),
  markTutorNotificationsReadForLearners: vi.fn(async () => 0),
  markTutorApprNotificationsReadForLearners: vi.fn(async () => 0)
}));
vi.mock('@cio/db/queries/coursework', () => ({ getSubmissionStatusRowsForLearners: vi.fn(async () => []) }));
vi.mock('@cio/db/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cio/db/audit')>()),
  recordAudit: vi.fn(async () => undefined)
}));
vi.mock('@cio/db/drizzle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cio/db/drizzle')>()),
  runInTransaction: (fn: (tx: unknown) => unknown) => fn({})
}));

import {
  getOrgMemberRoleAndStatus,
  getOrgMemberRoleId,
  listEnrolledCourseIds,
  listProtectedNamedTutorIds,
  moveAllocationsTx,
  switchCourseAllocationTx
} from '@cio/db/queries/allocation';
import { switchTutorForLearner } from '@api/services/organization/allocation';

const ORG = 'org-1';
const admin = { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG } as Actor;
const NAMED = 'tutor-named';
const COURSE_TUTOR = 'tutor-course';
const TO = 'tutor-to';
const L = 'learner-1';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOrgMemberRoleId).mockResolvedValue(3);
  vi.mocked(getOrgMemberRoleAndStatus).mockResolvedValue({ roleId: 2, status: 'ACTIVE' });
  vi.mocked(listEnrolledCourseIds).mockResolvedValue(['c1', 'c2']);
  vi.mocked(listProtectedNamedTutorIds).mockResolvedValue([NAMED]);
  vi.mocked(switchCourseAllocationTx).mockResolvedValue({
    switched: true,
    toAllocationId: 'alloc-to',
    toLinkCreated: true,
    fromLinkRemoved: false
  });
  vi.mocked(moveAllocationsTx).mockResolvedValue({
    moved: [{ learnerId: L, allocationId: 'alloc-new' }],
    alreadyWithTarget: []
  });
});

describe('switch tutor for ONE course vs the apprentice named tutor', () => {
  it('is refused with a readable 409 and nothing is written when the outgoing tutor is a named tutor', async () => {
    await expect(
      switchTutorForLearner(ORG, admin, { learnerId: L, fromTutorId: NAMED, toTutorId: TO, courseId: 'c1' })
    ).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('apprenticeship tutor')
    });
    expect(switchCourseAllocationTx).not.toHaveBeenCalled();
    expect(moveAllocationsTx).not.toHaveBeenCalled();
  });

  it('is allowed for a course tutor who is not a named tutor', async () => {
    const res = await switchTutorForLearner(ORG, admin, {
      learnerId: L,
      fromTutorId: COURSE_TUTOR,
      toTutorId: TO,
      courseId: 'c1'
    });
    expect(res).toEqual({ outcome: 'switched', allocationId: 'alloc-to' });
    expect(switchCourseAllocationTx).toHaveBeenCalledTimes(1);
  });

  it('behaves exactly as before for a learner with no apprenticeship (nobody is protected)', async () => {
    vi.mocked(listProtectedNamedTutorIds).mockResolvedValue([]);
    const res = await switchTutorForLearner(ORG, admin, {
      learnerId: L,
      fromTutorId: NAMED,
      toTutorId: TO,
      courseId: 'c1'
    });
    expect(res.outcome).toBe('switched');
    expect(switchCourseAllocationTx).toHaveBeenCalledTimes(1);
  });

  it('switching the WHOLE learner (no courseId) still moves the named tutor — only the one-course form is blocked', async () => {
    const res = await switchTutorForLearner(ORG, admin, { learnerId: L, fromTutorId: NAMED, toTutorId: TO });
    expect(res).toEqual({ outcome: 'switched', allocationId: 'alloc-new' });
    expect(moveAllocationsTx).toHaveBeenCalledTimes(1);
    expect(listProtectedNamedTutorIds).not.toHaveBeenCalled();
  });
});
