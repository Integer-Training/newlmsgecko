import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

// Manage-courses — a WITHDRAWN learner (groupmember role 5). "Remove a course" keeps the membership row (so marks,
// progress and the certificate survive) but the learner is no longer a member:
//   1. an invite / join link must NOT silently re-enrol them -> 403 with the exact message, and the invite is NOT
//      consumed (the transaction rolls back; no ACCEPTED audit, no use count);
//   2. the course People list (and the v1 API behind it) never lists them;
//   3. courseMemberMiddleware refuses them (403) and does not let program-backfill quietly re-admit them.
// Re-enrolment is an ADMIN action (Manage courses), never a link. DB is never touched.

const WITHDRAWN_MESSAGE = 'Your enrolment in this course was withdrawn. Please contact your administrator.';

const TX = { __tx: true } as const;
const events: string[] = [];

vi.mock('@cio/db/drizzle', () => ({
  db: {
    __db: true,
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      events.push('tx:begin');
      try {
        const out = await fn(TX);
        events.push('tx:commit');
        return out;
      } catch (error) {
        events.push('tx:rollback');
        throw error;
      }
    })
  }
}));
vi.mock('@cio/db/queries/course/invite', () => ({
  countInviteDistinctPreviewIps: vi.fn(async () => 0),
  createCourseInvite: vi.fn(),
  createCourseInviteAudit: vi.fn(async (values: { eventType: string }) => {
    events.push(`audit:${values.eventType}`);
    return {};
  }),
  getCourseInviteById: vi.fn(),
  getCourseInviteByTokenHash: vi.fn(),
  listCourseInviteAudit: vi.fn(),
  listCourseInviteAuditStats: vi.fn(),
  listCourseInvites: vi.fn(),
  optimisticIncrementCourseInviteUsedCount: vi.fn(async () => ({ id: 'inv1' })),
  revokeCourseInvite: vi.fn(),
  selectCourseInviteAcceptBundleByTokenHash: vi.fn()
}));
vi.mock('@cio/db/queries/organization', () => ({
  createOrganizationMember: vi.fn(async () => ({})),
  getOrganizationMemberIdByOrgAndProfile: vi.fn(async () => 5)
}));
vi.mock('@cio/db/queries/allocation', () => ({ getLearnerCourseMembershipTx: vi.fn(async () => null) }));
vi.mock('@cio/db/queries/group', () => ({
  addGroupMember: vi.fn(async () => ({})),
  getGroupMemberIdByGroupAndProfile: vi.fn(async () => 99),
  isUserCourseMemberOrOrgAdmin: vi.fn(async () => false)
}));
vi.mock('@cio/db/queries/course', () => ({
  getCourseById: vi.fn(),
  getCourseWithOrgData: vi.fn(),
  getCourseWithRelations: vi.fn(),
  isCourseSlugTaken: vi.fn(),
  updateCourseSlug: vi.fn()
}));
vi.mock('@cio/db/queries/auth', () => ({
  getProfileById: vi.fn(),
  getProfileByEmail: vi.fn(),
  markUserAndProfileEmailVerified: vi.fn(async () => {})
}));
vi.mock('@cio/db/queries/course/people', () => ({
  getCourseMembers: vi.fn(),
  getCourseMember: vi.fn(),
  addCourseMember: vi.fn(),
  deleteCourseMember: vi.fn(),
  updateCourseMember: vi.fn()
}));
vi.mock('@cio/db/queries/course/reset-progress', () => ({ resetStudentCourseProgress: vi.fn() }));
vi.mock('@api/services/course/join-recipients', () => ({ getStudentJoinedRecipientEmails: vi.fn(async () => []) }));
vi.mock('@cio/email', () => ({ buildEmailFromName: vi.fn(), buildEmailBranding: vi.fn(() => ({})) }));
vi.mock('@api/services/jobs', () => ({ enqueueTransactionalEmail: vi.fn(async () => {}) }));
vi.mock('@cio/core/config/dashboard-url', () => ({ getDashboardBaseUrl: vi.fn(() => 'http://dash') }));
vi.mock('@api/services/course/compliance', () => ({
  ensureComplianceEnrollmentRecordsForProfiles: vi.fn(async () => {})
}));
vi.mock('@api/services/organization/student-limit', () => ({ assertStudentCapacityOrThrow: vi.fn(async () => {}) }));
vi.mock('@api/services/course/session-invite', () => ({ getWelcomeSessionIcs: vi.fn() }));
vi.mock('@cio/analytics', () => ({ trackServerEvent: vi.fn(), SERVER_EVENTS: { ENROLLMENT_COMPLETED: 'x' } }));
vi.mock('@cio/core/services/course/course', () => ({ ensureProgramCourseAccess: vi.fn(async () => true) }));

import {
  countInviteDistinctPreviewIps,
  optimisticIncrementCourseInviteUsedCount,
  selectCourseInviteAcceptBundleByTokenHash
} from '@cio/db/queries/course/invite';
import { getGroupMemberIdByGroupAndProfile, isUserCourseMemberOrOrgAdmin } from '@cio/db/queries/group';
import { getLearnerCourseMembershipTx } from '@cio/db/queries/allocation';
import { getCourseWithRelations } from '@cio/db/queries/course';
import { markUserAndProfileEmailVerified } from '@cio/db/queries/auth';
import { getCourseMembers } from '@cio/db/queries/course/people';
import { ensureComplianceEnrollmentRecordsForProfiles } from '@api/services/course/compliance';
import { ensureProgramCourseAccess } from '@cio/core/services/course/course';
import { acceptStudentInvite, enrollInCourse } from '@api/services/course/invite';
import { listCourseMembers } from '@api/services/course/people';
import { courseMemberMiddleware } from '@api/middlewares/course-member';

const ROLE_STUDENT = 3;
const ROLE_WITHDRAWN = 5;

const bundle = {
  invite: {
    id: 'inv1',
    courseId: 'c1',
    roleId: 3,
    usedCount: 0,
    maxUses: 5,
    isRevoked: false,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    allowedEmails: [],
    allowedDomains: []
  },
  course: { id: 'c1', groupId: 'g1', title: 'Course', status: 'ACTIVE', metadata: null },
  organization: {
    id: 'o1',
    name: 'Org',
    siteName: 'org',
    customDomain: null,
    isCustomDomainVerified: false,
    avatarUrl: null,
    theme: null
  }
};
const user = { id: 'u-learner', email: 'learner@x.test' } as never;

beforeEach(() => {
  events.length = 0;
  vi.clearAllMocks();
  vi.mocked(selectCourseInviteAcceptBundleByTokenHash).mockResolvedValue(bundle as never);
  vi.mocked(countInviteDistinctPreviewIps).mockResolvedValue(0);
  vi.mocked(getGroupMemberIdByGroupAndProfile).mockResolvedValue(99 as never);
  vi.mocked(getLearnerCourseMembershipTx).mockResolvedValue({
    groupMemberId: '99',
    groupId: 'g1',
    roleId: ROLE_WITHDRAWN
  });
  vi.mocked(getCourseWithRelations).mockResolvedValue({
    groupId: 'g1',
    cost: 0,
    status: 'ACTIVE',
    isPublished: true,
    title: 'Course',
    metadata: null,
    org: { id: 'o1', settings: {} }
  } as never);
});

describe('invite link — a WITHDRAWN learner is refused, and the invite is NOT consumed', () => {
  it('acceptStudentInvite → 403 with the exact message', async () => {
    await expect(acceptStudentInvite('tok', user, { ipAddress: '1.1.1.1' })).rejects.toMatchObject({
      statusCode: 403,
      message: WITHDRAWN_MESSAGE
    });
  });

  it('the transaction rolls back: no use-count increment, no ACCEPTED audit, e-mail not marked verified', async () => {
    await acceptStudentInvite('tok', user, { ipAddress: '1.1.1.1' }).catch(() => undefined);
    expect(events).toContain('tx:rollback');
    expect(events).not.toContain('tx:commit');
    expect(events.some((e) => e.startsWith('audit:ACCEPTED'))).toBe(false);
    expect(optimisticIncrementCourseInviteUsedCount).not.toHaveBeenCalled();
    expect(markUserAndProfileEmailVerified).not.toHaveBeenCalled();
    expect(ensureComplianceEnrollmentRecordsForProfiles).not.toHaveBeenCalled();
  });

  it('the lookup runs on the TRANSACTION client (never the pool inside the tx)', async () => {
    await acceptStudentInvite('tok', user).catch(() => undefined);
    expect(vi.mocked(getLearnerCourseMembershipTx).mock.calls[0]?.[0]).toBe(TX);
    expect(vi.mocked(getLearnerCourseMembershipTx).mock.calls[0]?.slice(1)).toEqual(['u-learner', 'c1']);
  });

  it('an ENROLLED learner (role 3) opening the same invite is still told "already joined" (unchanged behaviour)', async () => {
    vi.mocked(getLearnerCourseMembershipTx).mockResolvedValue({
      groupMemberId: '99',
      groupId: 'g1',
      roleId: ROLE_STUDENT
    });
    await expect(acceptStudentInvite('tok', user)).resolves.toMatchObject({ alreadyJoined: true });
    expect(events).toContain('audit:ACCEPTED');
  });
});

describe('public join link (no token) — a WITHDRAWN learner is refused', () => {
  it('enrollInCourse → 403 with the exact message; no compliance record is written', async () => {
    await expect(enrollInCourse('c1', user, {})).rejects.toMatchObject({ statusCode: 403, message: WITHDRAWN_MESSAGE });
    expect(ensureComplianceEnrollmentRecordsForProfiles).not.toHaveBeenCalled();
  });

  it('an enrolled learner is still "already joined"', async () => {
    vi.mocked(getLearnerCourseMembershipTx).mockResolvedValue({
      groupMemberId: '99',
      groupId: 'g1',
      roleId: ROLE_STUDENT
    });
    await expect(enrollInCourse('c1', user, {})).resolves.toMatchObject({ success: true, alreadyJoined: true });
  });

  it('a token on the same endpoint takes the invite path and gets the same refusal', async () => {
    await expect(enrollInCourse('c1', user, { inviteToken: 'tok' })).rejects.toMatchObject({
      statusCode: 403,
      message: WITHDRAWN_MESSAGE
    });
  });
});

describe('course People list excludes WITHDRAWN (role 5)', () => {
  const m = (id: string, roleId: number | string) => ({ id, roleId, profile: { id: `p-${id}` } });

  it('listCourseMembers drops role-5 rows and keeps learners, tutors and admins', async () => {
    vi.mocked(getCourseMembers).mockResolvedValue([m('1', 3), m('2', 5), m('3', 2), m('4', 1), m('5', 5)] as never);
    const out = await listCourseMembers('c1');
    expect(out.map((x) => x.id)).toEqual(['1', '3', '4']);
  });

  it('a role id that arrives as a string ("5") is excluded too', async () => {
    vi.mocked(getCourseMembers).mockResolvedValue([m('1', '5'), m('2', '3')] as never);
    expect((await listCourseMembers('c1')).map((x) => x.id)).toEqual(['2']);
  });

  it('a course with only withdrawn learners lists nobody', async () => {
    vi.mocked(getCourseMembers).mockResolvedValue([m('1', 5)] as never);
    expect(await listCourseMembers('c1')).toEqual([]);
  });
});

describe('courseMemberMiddleware — a WITHDRAWN learner → 403', () => {
  const app = new Hono()
    .use('*', async (c, next) => {
      c.set('user', { id: 'u-learner' });
      await next();
    })
    .get('/course/:courseId/thing', courseMemberMiddleware, (c) => c.json({ ok: true }));

  beforeEach(() => {
    vi.mocked(isUserCourseMemberOrOrgAdmin).mockResolvedValue(false);
    vi.mocked(ensureProgramCourseAccess).mockResolvedValue(true as never); // would quietly re-admit via a program
  });

  it('withdrawn → 403 with the withdrawn message, and program-backfill is NOT consulted', async () => {
    const res = await app.request('/course/c1/thing');
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ success: false, error: WITHDRAWN_MESSAGE });
    expect(ensureProgramCourseAccess).not.toHaveBeenCalled();
  });

  it('a real member (the membership check, which excludes role 5) → 200', async () => {
    vi.mocked(isUserCourseMemberOrOrgAdmin).mockResolvedValue(true);
    expect((await app.request('/course/c1/thing')).status).toBe(200);
    expect(getLearnerCourseMembershipTx).not.toHaveBeenCalled();
  });

  it('a non-member with NO membership row still gets the program-backfill path as before', async () => {
    vi.mocked(getLearnerCourseMembershipTx).mockResolvedValue(null);
    expect((await app.request('/course/c1/thing')).status).toBe(200);
    expect(ensureProgramCourseAccess).toHaveBeenCalledWith('c1', 'u-learner');
  });

  it('a non-member, no row, no program access → the ordinary 403', async () => {
    vi.mocked(getLearnerCourseMembershipTx).mockResolvedValue(null);
    vi.mocked(ensureProgramCourseAccess).mockResolvedValue(false as never);
    const res = await app.request('/course/c1/thing');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/must be a member/i);
  });

  it('a member of ANOTHER role on the course (e.g. a tutor row) is not mistaken for withdrawn', async () => {
    vi.mocked(getLearnerCourseMembershipTx).mockResolvedValue({ groupMemberId: '7', groupId: 'g1', roleId: 2 });
    vi.mocked(ensureProgramCourseAccess).mockResolvedValue(false as never);
    const res = await app.request('/course/c1/thing');
    expect(res.status).toBe(403);
    expect((await res.json()).error).not.toBe(WITHDRAWN_MESSAGE);
  });
});
