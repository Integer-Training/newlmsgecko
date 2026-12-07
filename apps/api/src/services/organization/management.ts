import { AppError, ErrorCodes } from '@api/utils/errors';
import type { Actor } from '@cio/db/actor';
import { isRole } from '@cio/utils/auth';
import { ROLE } from '@cio/utils/constants';
import {
  getSuperAdminMemberId,
  getSuperAdminProfileId,
  listOrgAdminMembers,
  listApprenticeLearnerIds,
  listOrgLearnerMembers,
  listOrgTutorMembersFull,
  type OrgMemberRow
} from '@cio/db/queries/organization';
import { listAllocationsByOrg, listTutorLinksForLearners, type LearnerTutorLink } from '@cio/db/queries/allocation';
import { getCoursesForLearners, getEnrolmentsForLearners } from '@cio/db/queries/caseload';
import { getUnitTimeForLearners } from '@cio/db/queries/caseload';
import { getLastSeenForUserIds } from '@cio/db/queries/analytics';
import { getCachedOnlineMembers, getCachedOrgCounts } from '@api/services/dash/online-presence';
import { listAllCoursesForOrg } from '@cio/db/queries/onboarding';
import { listOrgTutorCourseAssignments, listTutorCourses, setTutorCourseAssignments } from '@cio/db/queries/course';
import { createOrgUser } from '@api/services/organization/users';
import { enrolNewLearner, validateNewLearnerEnrolments } from '@api/services/organization/learner-courses';
import { getOrganizationMemberByIdAndOrg } from '@cio/db/queries/organization';
import { getOrgMemberRoleId } from '@cio/db/queries/allocation';
import { getProfileById } from '@cio/db/queries/auth';
import { mintLoginLinkToken } from '@cio/db/auth';
import { recordAudit, AUDIT_ACTIONS } from '@cio/db/audit';

// Admin Learner-/Tutor-management — org-wide (organizationmember roleId, NOT allocation-scoped). Admin only.

const THIRTY_DAYS_MS = 30 * 86_400_000;

function assertAdmin(actor: Actor): asserts actor is Extract<Actor, { authenticated: true }> {
  if (!actor.authenticated) throw new AppError('Unauthorized', ErrorCodes.UNAUTHORIZED, 401);
  if (!isRole(actor, 'ADMIN')) throw new AppError('Admins only', ErrorCodes.FORBIDDEN, 403);
}

type Activity = 'active' | 'inactive' | 'created' | 'suspended';

function activityOf(status: string, lastSeen: string | null | undefined, now: number): Activity {
  if (status === 'DEACTIVATED') return 'suspended';
  if (!lastSeen) return 'created';
  return now - new Date(lastSeen).getTime() > THIRTY_DAYS_MS ? 'inactive' : 'active';
}

/** Which world a learner is in: regular courses, apprenticeship records, or both (derived, read-only). */
export type LearnerKind = 'course' | 'apprentice' | 'both';

export function learnerKindOf(courseCount: number, isApprentice: boolean): LearnerKind {
  if (isApprentice) return courseCount > 0 ? 'both' : 'apprentice';
  return 'course';
}

export interface CourseRef {
  courseId: string;
  title: string;
}
/** A learner's enrolled course with the tutor(s) whose link covers it ("Course — Tutor"); `noTutor` = nobody covers it. */
export interface LearnerCourseRef extends CourseRef {
  tutors: { tutorId: string; name: string | null; status: string | null }[];
  noTutor: boolean;
}
export interface LearnerMgmtRow {
  memberId: number;
  userId: string;
  name: string | null;
  email: string | null;
  status: string;
  activity: Activity;
  tutorName: string | null;
  /** All allocated tutors, oldest allocation first (tutorName = the first). */
  tutors: { tutorId: string; name: string | null }[];
  courses: LearnerCourseRef[];
  courseCount: number;
  kind: LearnerKind;
  timeSpentSeconds: number;
  lastLogin: string | null;
}
export interface LearnerManagement {
  kpis: { total: number; active: number; inactive: number; created: number; suspended: number };
  rows: LearnerMgmtRow[];
}

/** The Learner Management table: every org learner enriched with tutor, courses, time-spent, last-login. */
export async function getLearnerManagement(actor: Actor): Promise<LearnerManagement> {
  assertAdmin(actor);
  const orgId = actor.orgId;

  const members = await listOrgLearnerMembers(orgId);
  const learnerIds = members.map((m) => m.userId);

  const [allocations, enrolments, times, lastSeen, apprenticeIds, links] = await Promise.all([
    listAllocationsByOrg(orgId),
    getEnrolmentsForLearners(learnerIds),
    getUnitTimeForLearners(learnerIds),
    getLastSeenForUserIds(learnerIds),
    listApprenticeLearnerIds(orgId),
    listTutorLinksForLearners(learnerIds)
  ]);
  const apprentices = new Set(apprenticeIds);

  // learner → first allocated tutor name.
  const tutorByLearner = new Map<string, string>();
  const tutorsByLearner = new Map<string, { tutorId: string; name: string | null }[]>();
  for (const a of allocations) {
    if (a.learnerName === undefined) continue;
    if (!tutorByLearner.has(a.learnerId) && a.tutorName) tutorByLearner.set(a.learnerId, a.tutorName);
    // listAllocationsByOrg is ordered by createdAt, so each learner's tutors come out oldest-first.
    const list = tutorsByLearner.get(a.learnerId) ?? [];
    list.push({ tutorId: a.tutorId, name: a.tutorName });
    tutorsByLearner.set(a.learnerId, list);
  }
  // learner → courses, each with the tutor(s) whose link covers it (an unscoped link covers every course).
  const linksByLearner = new Map<string, LearnerTutorLink[]>();
  for (const l of links) {
    const list = linksByLearner.get(l.learnerId) ?? [];
    list.push(l);
    linksByLearner.set(l.learnerId, list);
  }
  const coursesByLearner = new Map<string, LearnerCourseRef[]>();
  for (const e of enrolments) {
    const tutors = (linksByLearner.get(e.learnerId) ?? [])
      .filter((l) => !l.scoped || l.courseIds.includes(e.courseId))
      .map((l) => ({ tutorId: l.tutorId, name: l.tutorName, status: l.tutorStatus }));
    const list = coursesByLearner.get(e.learnerId) ?? [];
    list.push({ courseId: e.courseId, title: e.title, tutors, noTutor: tutors.length === 0 });
    coursesByLearner.set(e.learnerId, list);
  }
  // learner → total seconds.
  const secondsByLearner = new Map<string, number>();
  for (const t of times) secondsByLearner.set(t.learnerId, (secondsByLearner.get(t.learnerId) ?? 0) + t.seconds);

  const now = Date.now();
  const kpis = { total: members.length, active: 0, inactive: 0, created: 0, suspended: 0 };

  const rows: LearnerMgmtRow[] = members.map((m) => {
    const last = lastSeen.get(m.userId) ?? null;
    const activity = activityOf(m.status, last, now);
    kpis[activity]++;
    const courses = coursesByLearner.get(m.userId) ?? [];
    return {
      memberId: m.memberId,
      userId: m.userId,
      name: m.name,
      email: m.email,
      status: m.status,
      activity,
      tutorName: tutorByLearner.get(m.userId) ?? null,
      tutors: tutorsByLearner.get(m.userId) ?? [],
      courses,
      courseCount: courses.length,
      kind: learnerKindOf(courses.length, apprentices.has(m.userId)),
      timeSpentSeconds: secondsByLearner.get(m.userId) ?? 0,
      lastLogin: last
    };
  });

  return { kpis, rows };
}

export interface TutorMgmtRow {
  memberId: number;
  userId: string;
  name: string | null;
  email: string | null;
  status: string;
  learnerCount: number;
  courses: CourseRef[];
}
export interface TutorManagement {
  count: number;
  rows: TutorMgmtRow[];
}

/** The Tutor Management table: every org tutor with their allocated-learner count + caseload courses. */
export async function getTutorManagement(actor: Actor): Promise<TutorManagement> {
  assertAdmin(actor);
  const orgId = actor.orgId;

  const [members, allocations, assignments] = await Promise.all([
    listOrgTutorMembersFull(orgId),
    listAllocationsByOrg(orgId),
    listOrgTutorCourseAssignments(orgId)
  ]);

  // tutor → allocated learner ids.
  const learnersByTutor = new Map<string, Set<string>>();
  for (const a of allocations) {
    const set = learnersByTutor.get(a.tutorId) ?? new Set<string>();
    set.add(a.learnerId);
    learnersByTutor.set(a.tutorId, set);
  }

  // tutor → directly-assigned (taught) courses.
  const assignedByTutor = new Map<string, Map<string, string>>();
  for (const a of assignments) {
    if (!a.tutorId) continue;
    const map = assignedByTutor.get(a.tutorId) ?? new Map<string, string>();
    map.set(a.courseId, a.title ?? 'Untitled course');
    assignedByTutor.set(a.tutorId, map);
  }

  // All allocated learners' enrolments once → per-learner courses, then aggregate distinct per tutor. A SCOPED link
  // only counts the courses it covers (so tutor B isn't credited with course 1 of a learner it only handles on course 2).
  const allLearnerIds = [...new Set(allocations.map((a) => a.learnerId))];
  const [enrolments, links] = await Promise.all([
    getEnrolmentsForLearners(allLearnerIds),
    listTutorLinksForLearners(allLearnerIds)
  ]);
  const coursesByLearner = new Map<string, CourseRef[]>();
  for (const e of enrolments) {
    const list = coursesByLearner.get(e.learnerId) ?? [];
    list.push({ courseId: e.courseId, title: e.title });
    coursesByLearner.set(e.learnerId, list);
  }
  const scopeByTutorLearner = new Map<string, Set<string> | 'all'>();
  for (const l of links)
    scopeByTutorLearner.set(`${l.tutorId}:${l.learnerId}`, l.scoped ? new Set(l.courseIds) : 'all');

  const rows: TutorMgmtRow[] = members.map((m) => {
    const learners = learnersByTutor.get(m.userId) ?? new Set<string>();
    // Courses = directly-assigned (taught) courses ∪ courses derived from allocated learners' enrolments.
    const courseMap = new Map<string, string>(assignedByTutor.get(m.userId) ?? new Map());
    for (const learnerId of learners) {
      const scope = scopeByTutorLearner.get(`${m.userId}:${learnerId}`) ?? 'all';
      for (const c of coursesByLearner.get(learnerId) ?? []) {
        if (scope === 'all' || scope.has(c.courseId)) courseMap.set(c.courseId, c.title);
      }
    }
    return {
      memberId: m.memberId,
      userId: m.userId,
      name: m.name,
      email: m.email,
      status: m.status,
      learnerCount: learners.size,
      courses: [...courseMap.entries()].map(([courseId, title]) => ({ courseId, title }))
    };
  });

  return { count: members.length, rows };
}

export interface AdminMgmtRow {
  memberId: number;
  userId: string;
  name: string | null;
  email: string | null;
  status: string;
  lastLogin: string | null;
  isSuperAdmin: boolean;
  isSelf: boolean;
}
export interface AdminManagement {
  count: number;
  rows: AdminMgmtRow[];
  /** Whether the CALLER may create another admin — only the super admin can. Drives the "New Admin" button. */
  canCreateAdmins: boolean;
}

/**
 * The Admin Management table: every org admin, flagged with isSuperAdmin (the protected earliest admin whose
 * password can't be reset) and isSelf (the caller — who resets via Change Password, not here). Admin only.
 * `canCreateAdmins` is true only for the super admin (only they may create another admin).
 */
export async function getAdminManagement(actor: Actor): Promise<AdminManagement> {
  assertAdmin(actor);
  const orgId = actor.orgId;

  const [members, superAdminMemberId] = await Promise.all([listOrgAdminMembers(orgId), getSuperAdminMemberId(orgId)]);
  const lastSeen = await getLastSeenForUserIds(members.map((m) => m.userId));

  const rows: AdminMgmtRow[] = members.map((m) => ({
    memberId: m.memberId,
    userId: m.userId,
    name: m.name,
    email: m.email,
    status: m.status,
    lastLogin: lastSeen.get(m.userId) ?? null,
    isSuperAdmin: m.memberId === superAdminMemberId,
    isSelf: actor.userId === m.userId
  }));

  const canCreateAdmins = rows.some((r) => r.isSelf && r.isSuperAdmin);
  return { count: members.length, rows, canCreateAdmins };
}

export interface OrgSummary {
  learners: { total: number; suspended: number };
  tutors: { total: number; suspended: number };
  admins: { total: number; suspended: number };
  managers: { total: number };
  courses: { published: number; draft: number };
  online: number;
}

/** A lightweight org summary (role counts, course published/draft, live-online count) for the header context
 *  bar. Admin only (asserted fresh on every call). The three reads are per-org single-flight cached for ~15s
 *  (services/dash/online-presence.ts) so many open admin tabs polling it don't each hit the database. */
export async function getOrgSummary(actor: Actor): Promise<OrgSummary> {
  assertAdmin(actor);
  const orgId = actor.orgId;
  const [{ roleCounts, courses }, online] = await Promise.all([
    getCachedOrgCounts(orgId),
    getCachedOnlineMembers(orgId) // the "Online now" 5-minute window
  ]);
  const tally = (roleId: number) => {
    let total = 0;
    let suspended = 0;
    for (const r of roleCounts) {
      if (r.roleId !== roleId) continue;
      total += r.count;
      if (r.status === 'DEACTIVATED') suspended += r.count;
    }
    return { total, suspended };
  };
  return {
    learners: tally(ROLE.STUDENT),
    tutors: tally(ROLE.TUTOR),
    admins: tally(ROLE.ADMIN),
    managers: { total: tally(ROLE.MANAGER).total },
    courses,
    online: online.length
  };
}

export interface CreateAdminInput {
  firstName: string;
  lastName: string;
  email: string;
}

/**
 * Create an admin (auto-gen password revealed). SUPER-ADMIN ONLY — a regular admin cannot mint another admin.
 * No course/tutor association (admins don't teach or get allocated). Mirrors createTutor otherwise.
 */
export async function createAdmin(actor: Actor, input: CreateAdminInput): Promise<CreateResult> {
  assertAdmin(actor);
  const superAdminProfileId = await getSuperAdminProfileId(actor.orgId);
  if (superAdminProfileId !== actor.userId) {
    throw new AppError('Only the super admin can create admins', ErrorCodes.FORBIDDEN, 403);
  }
  const name = `${input.firstName.trim()} ${input.lastName.trim()}`.trim();
  if (!name) throw new AppError('A name is required', ErrorCodes.VALIDATION_ERROR, 400, 'firstName');
  const email = input.email.trim().toLowerCase();
  const { userId, temporaryPassword } = await createOrgUser(actor.orgId, actor, {
    name,
    email,
    roleId: ROLE.ADMIN
  });
  return { userId, name, temporaryPassword };
}

export interface CreateLearnerInput {
  firstName: string;
  lastName: string;
  email: string;
  /** Legacy single-course form (kept for old clients); both are required together when `enrolments` is absent. */
  courseId?: string;
  tutorId?: string;
  /** 1–20 courses, each with its tutor. The FIRST enrolment's tutor is the learner's primary (oldest) tutor. */
  enrolments?: { courseId: string; tutorId: string }[];
}
export interface CreateResult {
  userId: string;
  name: string;
  temporaryPassword: string;
}

/**
 * Create a learner (auto-gen password revealed), enrol into course(s) + allocate each course's tutor. Admin. Accepts the
 * legacy single `courseId` + `tutorId` or the new `enrolments` list (the first one's tutor is the primary).
 */
export async function createLearner(actor: Actor, input: CreateLearnerInput): Promise<CreateResult> {
  assertAdmin(actor);
  const orgId = actor.orgId;
  const name = `${input.firstName.trim()} ${input.lastName.trim()}`.trim();
  if (!name) throw new AppError('A name is required', ErrorCodes.VALIDATION_ERROR, 400, 'firstName');
  const email = input.email.trim().toLowerCase();

  // A learner is always enrolled in at least one course with a tutor. The new `enrolments` list also requires each
  // tutor to be on that course's team; the legacy pair keeps its old rule (any active tutor of the org).
  const useList = !!input.enrolments?.length;
  const enrolments = useList
    ? input.enrolments!
    : input.courseId && input.tutorId
      ? [{ courseId: input.courseId, tutorId: input.tutorId }]
      : [];
  if (enrolments.length === 0) {
    throw new AppError('Choose at least one course and its tutor', ErrorCodes.VALIDATION_ERROR, 400, 'enrolments');
  }

  // Validate EVERYTHING before creating the account so a bad id doesn't leave an orphan: each course must belong to
  // this org and be published; each tutor must be an active tutor of this org.
  await validateNewLearnerEnrolments(actor, enrolments, useList);

  const { userId, temporaryPassword } = await createOrgUser(orgId, actor, { name, email, roleId: ROLE.STUDENT });

  // Enrol + allocate (one transaction per course, in order, so the first course's tutor is the primary tutor) and
  // write the compliance records. Same logic as Manage courses.
  await enrolNewLearner(actor, userId, email, enrolments, useList);

  return { userId, name, temporaryPassword };
}

export interface CreateTutorInput {
  firstName: string;
  lastName: string;
  email: string;
  courseIds?: string[] | null;
}

/** Create a tutor (auto-gen password revealed), optionally assigning them to teach courses. Admin. */
export async function createTutor(actor: Actor, input: CreateTutorInput): Promise<CreateResult> {
  assertAdmin(actor);
  const name = `${input.firstName.trim()} ${input.lastName.trim()}`.trim();
  if (!name) throw new AppError('A name is required', ErrorCodes.VALIDATION_ERROR, 400, 'firstName');
  const email = input.email.trim().toLowerCase();
  const { userId, temporaryPassword } = await createOrgUser(actor.orgId, actor, {
    name,
    email,
    roleId: ROLE.TUTOR
  });
  if (input.courseIds && input.courseIds.length > 0) {
    await setTutorCourseAssignments(actor.orgId, userId, email, input.courseIds);
  }
  return { userId, name, temporaryPassword };
}

/** Resolve a member id → a TUTOR profile in this org (or 404/400). Guards the course-assignment endpoints. */
async function resolveTutorMember(
  actor: Extract<Actor, { authenticated: true }>,
  memberId: number
): Promise<{ profileId: string; email: string | null }> {
  const orgId = actor.orgId;
  const member = await getOrganizationMemberByIdAndOrg(memberId, orgId);
  if (!member?.profileId) throw new AppError('Tutor not found in this organization', ErrorCodes.NOT_FOUND, 404);
  const roleId = await getOrgMemberRoleId(orgId, member.profileId);
  if (roleId !== ROLE.TUTOR) throw new AppError('This member is not a tutor', ErrorCodes.VALIDATION_ERROR, 400);
  const profile = await getProfileById(member.profileId);
  return { profileId: member.profileId, email: profile?.email ?? null };
}

export interface TutorCoursesResult {
  assignedCourseIds: string[];
  courses: { courseId: string; title: string | null }[];
}

/** Every assignable course in the org (published or draft) — for the create-tutor course picker. Admin. */
export async function listAssignableCourses(actor: Actor): Promise<{ courseId: string; title: string | null }[]> {
  assertAdmin(actor);
  return listAllCoursesForOrg(actor.orgId);
}

/** The tutor's currently-assigned (taught) course ids + every assignable org course. Admin. */
export async function getTutorCourses(actor: Actor, memberId: number): Promise<TutorCoursesResult> {
  assertAdmin(actor);
  const { profileId } = await resolveTutorMember(actor, memberId);
  const [assigned, courses] = await Promise.all([
    listTutorCourses(actor.orgId, profileId),
    listAllCoursesForOrg(actor.orgId)
  ]);
  return { assignedCourseIds: assigned.map((c) => c.courseId), courses };
}

/** Set a tutor's taught courses to exactly `courseIds` (org-scoped reconcile). Returns the new set. Admin. */
export async function setTutorCourses(
  actor: Actor,
  memberId: number,
  courseIds: string[]
): Promise<TutorCoursesResult> {
  assertAdmin(actor);
  const { profileId, email } = await resolveTutorMember(actor, memberId);
  await setTutorCourseAssignments(actor.orgId, profileId, email, courseIds);

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_STATUS_CHANGED,
    entityType: 'user',
    entityId: profileId,
    metadata: { tutor_courses_set: courseIds.length }
  });

  const [assigned, courses] = await Promise.all([
    listTutorCourses(actor.orgId, profileId),
    listAllCoursesForOrg(actor.orgId)
  ]);
  return { assignedCourseIds: assigned.map((c) => c.courseId), courses };
}

export interface ImpersonationStart {
  token: string;
  adminUserId: string;
  adminEmail: string;
  targetName: string | null;
}

/**
 * Admin "Login as" — mint a short-lived login-link token for a target learner/tutor. The route sets a
 * signed cookie remembering the admin so "Return to admin" can restore them. Admin can only impersonate a
 * LEARNER or TUTOR (never another admin/manager). Audited.
 */
export async function startImpersonation(actor: Actor, memberId: number): Promise<ImpersonationStart> {
  assertAdmin(actor);
  const orgId = actor.orgId;
  const member = await getOrganizationMemberByIdAndOrg(memberId, orgId);
  if (!member?.profileId) throw new AppError('User not found in this organization', ErrorCodes.NOT_FOUND, 404);

  const targetRole = await getOrgMemberRoleId(orgId, member.profileId);
  if (targetRole !== ROLE.STUDENT && targetRole !== ROLE.TUTOR) {
    throw new AppError('You can only view as a learner or a tutor', ErrorCodes.FORBIDDEN, 403);
  }

  const [target, admin] = await Promise.all([getProfileById(member.profileId), getProfileById(actor.userId)]);
  if (!target?.email) throw new AppError('This account has no email', ErrorCodes.NOT_FOUND, 404);
  if (!admin?.email) throw new AppError('Your account has no email', ErrorCodes.INTERNAL_ERROR, 500);

  const token = await mintLoginLinkToken({ userId: member.profileId, email: target.email, ttlMinutes: 5 });

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_STATUS_CHANGED,
    entityType: 'user',
    entityId: member.profileId,
    metadata: { impersonation_started: true }
  });

  return { token, adminUserId: actor.userId, adminEmail: admin.email, targetName: target.fullname ?? null };
}

/** Mint a login-link token that returns an impersonating admin to their own account. */
export async function mintReturnToAdminToken(adminUserId: string, adminEmail: string): Promise<string> {
  return mintLoginLinkToken({ userId: adminUserId, email: adminEmail, ttlMinutes: 5 });
}

export type { OrgMemberRow };
