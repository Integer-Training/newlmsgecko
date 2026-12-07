import { createHash } from 'crypto';

import { AppError, ErrorCodes } from '@api/utils/errors';
import type { Actor } from '@cio/db/actor';
import { recordAudit, AUDIT_ACTIONS } from '@cio/db/audit';
import { db, runInTransaction, sql, type DbOrTxClient, type TxClient } from '@cio/db/drizzle';
import { isRole } from '@cio/utils/auth';
import { ROLE } from '@cio/utils/constants';
import type { LearnerEnrolmentInput, SetLearnerCoursesInput } from '@cio/utils/validation/coursework/allocation';
import {
  addTutorToCourseTeamTx,
  canonicaliseLearnerLinksTx,
  deleteAllocationByIdTx,
  excludeCourseFromOtherLinksTx,
  getLearnerCourseMembershipTx,
  getOrgMemberRoleAndStatus,
  getOrgMemberRoleId,
  getTutorCourseScope,
  insertStudentMembershipTx,
  listCourseTeamTutors,
  listLearnerCourseMemberships,
  listOrgCourseOptions,
  listProtectedNamedTutorIds,
  listTutorLinksForLearners,
  listMemberCourseIds,
  listEnrolledCourseIds,
  lockLearnerForUpdateTx,
  reenrolCourseMembershipTx,
  setTutorScopeForLearnerTx,
  withdrawCourseMembershipTx,
  type CourseTeamTutor,
  type LearnerCourseMembership,
  type LearnerTutorLink
} from '@cio/db/queries/allocation';
import { getOrganizationMemberByIdAndOrg } from '@cio/db/queries/organization';
import { getProfileById } from '@cio/db/queries/auth';
import { getCourseEnrolmentTarget } from '@cio/db/queries/onboarding';
import { getCourseWithOrgData } from '@cio/db/queries/course';
import {
  archiveThreadForPair,
  getProfileNamesByIds,
  markTutorNotificationsReadForLearners
} from '@cio/db/queries/comms';
import { getDashboardBaseUrl } from '@cio/core/config/dashboard-url';
import { buildEmailBranding, buildEmailFromName } from '@cio/email';
import { enqueueTransactionalEmail } from '@api/services/jobs';
import { ensureComplianceEnrollmentRecordsForProfiles } from '@api/services/course/compliance';
import { getStudentJoinedRecipientEmails } from '@api/services/course/join-recipients';
import { getWelcomeSessionIcs } from '@api/services/course/session-invite';

// Admin "Manage courses" for ONE learner (docs/plan fancy-zooming-fog): enrol / withdraw courses and choose the tutor
// of each course, atomically and idempotently.
//
//  - A learner's tutor link is one row per tutor (`tutor_allocation`), UNSCOPED (covers every enrolled course) or
//    SCOPED (only the listed courses, `tutor_allocation_course`). Saving keeps the canonical form: a tutor covering
//    ALL the learner's enrolled courses is stored unscoped.
//  - "Remove" a course = WITHDRAW (groupmember role STUDENT -> WITHDRAWN). The membership row, marks, progress and
//    certificate are kept; re-adding flips it back.
//  - The apprentice's NAMED tutor (the tutor_allocation pair, always an unscoped link) is PROTECTED (owner decision
//    6a): Manage courses never narrows, scopes or deletes it. The named tutor keeps covering every course alongside
//    the course's chosen tutor. Course withdrawal and apprenticeship withdrawal are independent (9a): nothing here
//    reads or writes appr_enrolment.withdrawn_at beyond deciding who is protected.
//  - Everything runs under a row lock on the learner + an optimistic `version`, so a double click or two admins can't
//    interleave. Side effects (compliance records, notification clean-up, audit, emails) are best-effort AFTER commit.

function assertAdmin(actor: Actor): asserts actor is Extract<Actor, { authenticated: true }> {
  if (!actor.authenticated) throw new AppError('Unauthorized', ErrorCodes.UNAUTHORIZED, 401);
  if (!isRole(actor, 'ADMIN')) throw new AppError('Admins only', ErrorCodes.FORBIDDEN, 403);
}

// ── Response shapes (frozen — the dashboard builds against these) ───────────────────────────────────────────────

export interface CourseTutorRef {
  tutorId: string;
  name: string | null;
  /** ACTIVE | DEACTIVATED (a deactivated tutor is shown, flagged, but can't be newly picked). */
  status: string | null;
}

export interface LearnerCourseRow {
  courseId: string;
  title: string;
  status: 'enrolled' | 'withdrawn';
  /** The tutor(s) whose link currently covers this course (empty for a withdrawn course, or when nobody covers it). */
  tutors: CourseTutorRef[];
  /** ACTIVE + DEACTIVATED tutors on this course's team — the pool the tutor select offers (filter ACTIVE client-side). */
  teamTutors: CourseTutorRef[];
}

export interface AssignableCourseRow {
  courseId: string;
  title: string;
  /** The learner was enrolled here before and withdrawn — adding it restores their work. */
  previouslyEnrolled: boolean;
  teamTutors: CourseTutorRef[];
}

export interface LearnerCoursesView {
  /** Opaque optimistic-concurrency token — send it back unchanged on PUT. */
  version: string;
  learner: { memberId: number; profileId: string; name: string | null };
  /** Enrolled AND withdrawn courses of this learner (withdrawn last). */
  courses: LearnerCourseRow[];
  /** Published org courses the learner is not currently enrolled in (incl. previously withdrawn ones). */
  assignable: AssignableCourseRow[];
  /**
   * The learner's apprenticeship (named) tutors — whole-learner links that Manage courses never narrows or removes.
   * Empty for a learner with no active apprenticeship. The UI shows: "The apprenticeship tutor keeps this learner's
   * apprenticeship; choosing a course tutor here does not change it."
   */
  namedTutorIds: string[];
}

// ── State + version ─────────────────────────────────────────────────────────────────────────────────────────────

interface LearnerState {
  memberships: LearnerCourseMembership[];
  links: LearnerTutorLink[];
}

async function loadState(client: DbOrTxClient, orgId: string, learnerId: string): Promise<LearnerState> {
  const [memberships, links] = await Promise.all([
    listLearnerCourseMemberships(learnerId, orgId, client),
    listTutorLinksForLearners([learnerId], client)
  ]);
  return { memberships, links };
}

/** Stable hash of the learner's enrolments + tutor links + scopes (independent of read order). */
function versionOf(state: LearnerState): string {
  const m = state.memberships.map((x) => `${x.courseId}:${x.status}`).sort();
  const l = state.links.map((x) => `${x.tutorId}:${x.scoped ? 1 : 0}:${[...x.courseIds].sort().join(',')}`).sort();
  return createHash('sha256').update(JSON.stringify({ m, l })).digest('hex').slice(0, 24);
}

/** Does this link cover this course (given the learner's enrolled set)? Unscoped covers every enrolled course. */
function linkCovers(link: LearnerTutorLink, courseId: string, enrolled: Set<string>): boolean {
  return enrolled.has(courseId) && (!link.scoped || link.courseIds.includes(courseId));
}

/** tutorId -> the enrolled course ids that tutor's link covers. */
function coverageByTutor(state: LearnerState): Map<string, Set<string>> {
  const enrolled = new Set(state.memberships.filter((m) => m.status === 'enrolled').map((m) => m.courseId));
  const out = new Map<string, Set<string>>();
  for (const link of state.links) {
    out.set(link.tutorId, new Set([...enrolled].filter((id) => linkCovers(link, id, enrolled))));
  }
  return out;
}

async function resolveLearner(
  actor: Extract<Actor, { authenticated: true }>,
  memberId: number
): Promise<{ profileId: string }> {
  const member = await getOrganizationMemberByIdAndOrg(memberId, actor.orgId);
  if (!member?.profileId) throw new AppError('Learner not found', ErrorCodes.NOT_FOUND, 404);
  if ((await getOrgMemberRoleId(actor.orgId, member.profileId)) !== ROLE.STUDENT) {
    throw new AppError('Learner not found', ErrorCodes.NOT_FOUND, 404);
  }
  return { profileId: member.profileId };
}

function teamRef(t: CourseTeamTutor): CourseTutorRef {
  return { tutorId: t.tutorId, name: t.name, status: t.status };
}

async function buildView(
  orgId: string,
  memberId: number,
  learnerId: string,
  client: DbOrTxClient
): Promise<LearnerCoursesView> {
  const [state, options, names, namedTutorIds] = await Promise.all([
    loadState(client, orgId, learnerId),
    listOrgCourseOptions(orgId, client),
    getProfileNamesByIds([learnerId], client),
    listProtectedNamedTutorIds(learnerId, orgId, client)
  ]);
  const courseIds = [...new Set([...state.memberships.map((m) => m.courseId), ...options.map((o) => o.courseId)])];
  const teams = await listCourseTeamTutors(courseIds, client);
  const enrolled = new Set(state.memberships.filter((m) => m.status === 'enrolled').map((m) => m.courseId));

  const courses: LearnerCourseRow[] = state.memberships.map((m) => ({
    courseId: m.courseId,
    title: m.title,
    status: m.status,
    tutors:
      m.status === 'enrolled'
        ? state.links
            .filter((l) => linkCovers(l, m.courseId, enrolled))
            .map((l) => ({ tutorId: l.tutorId, name: l.tutorName, status: l.tutorStatus }))
        : [],
    teamTutors: (teams.get(m.courseId) ?? []).map(teamRef)
  }));
  // Enrolled first (title order is kept within each group), withdrawn last.
  courses.sort((a, b) => Number(a.status === 'withdrawn') - Number(b.status === 'withdrawn'));

  const withdrawn = new Set(state.memberships.filter((m) => m.status === 'withdrawn').map((m) => m.courseId));
  const assignable: AssignableCourseRow[] = options
    .filter((o) => o.isPublished && !enrolled.has(o.courseId))
    .map((o) => ({
      courseId: o.courseId,
      title: o.title,
      previouslyEnrolled: withdrawn.has(o.courseId),
      teamTutors: (teams.get(o.courseId) ?? []).map(teamRef)
    }));

  return {
    version: versionOf(state),
    learner: { memberId, profileId: learnerId, name: names[0]?.name ?? null },
    courses,
    assignable,
    namedTutorIds
  };
}

/** A learner's courses (enrolled + withdrawn) with the tutor of each, the courses an admin can still add, and a version. Admin. */
export async function getLearnerCourses(actor: Actor, memberId: number): Promise<LearnerCoursesView> {
  assertAdmin(actor);
  const { profileId } = await resolveLearner(actor, memberId);
  return buildView(actor.orgId, memberId, profileId, db);
}

// ── Apply (shared by PUT and create-learner) ────────────────────────────────────────────────────────────────────

interface ApplyOptions {
  /** PUT: declarative — courses absent from the desired list are withdrawn. Create: additive only. */
  removeMissing: boolean;
  /** When set, a version mismatch is a 409 (unless the learner already matches the request exactly). */
  version?: string;
  /** Require each tutor to be on the course team (PUT + the new create form); the legacy create pair is exempt. */
  requireTeamTutor: boolean;
  /** Create only: give each new link a strictly later created_at so the FIRST course's tutor stays the oldest link. */
  staggerLinkCreatedAt?: boolean;
}

interface ApplyResult {
  added: string[];
  withdrawn: string[];
  /** Tutors whose coverage of this learner shrank (they get their unread alerts cleared). */
  tutorsWhoLost: string[];
  /** Tutors whose link changed in any way (created / deleted / scope changed) with their coverage afterwards. */
  scopeChanges: { tutorId: string; courseIds: string[]; linkRemoved: boolean }[];
  /** Tutor links that did not exist before (each gets an allocation.created audit). */
  createdLinks: { allocationId: string; tutorId: string }[];
  changed: boolean;
}

async function validateDesired(
  tx: DbOrTxClient,
  orgId: string,
  desired: LearnerEnrolmentInput[],
  state: LearnerState,
  requireTeamTutor: boolean
): Promise<void> {
  const options = new Map((await listOrgCourseOptions(orgId, tx)).map((o) => [o.courseId, o] as const));
  const enrolled = new Set(state.memberships.filter((m) => m.status === 'enrolled').map((m) => m.courseId));
  const teams = await listCourseTeamTutors(
    desired.map((d) => d.courseId),
    tx
  );
  const tutorOk = new Map<string, boolean>();
  for (const d of desired) {
    const course = options.get(d.courseId);
    if (!course) throw new AppError('Course not found', ErrorCodes.NOT_FOUND, 404, 'courseId');
    // An UNCHANGED row (already enrolled, and the chosen tutor's link already covers the course) passes untouched, so a
    // legacy unscoped tutor who isn't on the team — or one since deactivated — never blocks saving another course.
    if (
      enrolled.has(d.courseId) &&
      state.links.some((l) => l.tutorId === d.tutorId && linkCovers(l, d.courseId, enrolled))
    ) {
      continue;
    }
    if (!enrolled.has(d.courseId) && !course.isPublished) {
      throw new AppError(
        `You can only enrol into a published course (“${course.title}” is a draft)`,
        ErrorCodes.VALIDATION_ERROR,
        400,
        'courseId'
      );
    }
    if (!tutorOk.has(d.tutorId)) {
      const t = await getOrgMemberRoleAndStatus(orgId, d.tutorId);
      if (t?.roleId !== ROLE.TUTOR) {
        throw new AppError(
          'The selected tutor is not a tutor in this organization',
          ErrorCodes.VALIDATION_ERROR,
          400,
          'tutorId'
        );
      }
      if (t.status !== 'ACTIVE') {
        throw new AppError('The selected tutor is not active', ErrorCodes.VALIDATION_ERROR, 400, 'tutorId');
      }
      tutorOk.set(d.tutorId, true);
    }
    if (requireTeamTutor && !(teams.get(d.courseId) ?? []).some((t) => t.tutorId === d.tutorId)) {
      throw new AppError(
        `That tutor is not on the team for “${course.title}” — add them to the course first`,
        ErrorCodes.VALIDATION_ERROR,
        400,
        'tutorId'
      );
    }
  }
}

/** Does the learner already match this exact request (same enrolled set, each chosen tutor already covers its course)? */
function alreadyMatches(state: LearnerState, desired: LearnerEnrolmentInput[], removeMissing: boolean): boolean {
  const enrolled = new Set(state.memberships.filter((m) => m.status === 'enrolled').map((m) => m.courseId));
  const want = new Set(desired.map((d) => d.courseId));
  if (removeMissing && (enrolled.size !== want.size || [...enrolled].some((id) => !want.has(id)))) return false;
  return desired.every(
    (d) =>
      enrolled.has(d.courseId) &&
      state.links.some((l) => l.tutorId === d.tutorId && linkCovers(l, d.courseId, enrolled))
  );
}

/**
 * The core: bring the learner to the desired courses + tutors inside ONE transaction. See the file header for the
 * model. Per course the chosen tutor becomes THE tutor of that course when they did not already cover it (or the
 * course is newly enrolled): other tutors lose that course (unscoped links narrow to the rest, scoped links drop it).
 * A scoped link left with no course is deleted and its thread archived.
 */
function applyLearnerCourses(
  actor: Extract<Actor, { authenticated: true }>,
  learnerId: string,
  learnerEmail: string | null,
  desired: LearnerEnrolmentInput[],
  opts: ApplyOptions
): Promise<ApplyResult> {
  return runInTransaction((tx) => applyInTx(tx, actor, learnerId, learnerEmail, desired, opts));
}

async function applyInTx(
  tx: TxClient,
  actor: Extract<Actor, { authenticated: true }>,
  learnerId: string,
  learnerEmail: string | null,
  desired: LearnerEnrolmentInput[],
  opts: ApplyOptions
): Promise<ApplyResult> {
  const orgId = actor.orgId;
  {
    if (!(await lockLearnerForUpdateTx(tx, learnerId))) {
      throw new AppError('Learner not found', ErrorCodes.NOT_FOUND, 404);
    }
    const before = await loadState(tx, orgId, learnerId);
    const noop: ApplyResult = {
      added: [],
      withdrawn: [],
      tutorsWhoLost: [],
      scopeChanges: [],
      createdLinks: [],
      changed: false
    };

    if (opts.version !== undefined && opts.version !== versionOf(before)) {
      // Someone changed this learner since the admin loaded it. A repeat of the SAME request (double click) is benign.
      if (alreadyMatches(before, desired, opts.removeMissing)) return noop;
      throw new AppError('This learner was changed by someone else — refresh and try again', ErrorCodes.CONFLICT, 409);
    }
    await validateDesired(tx, orgId, desired, before, opts.requireTeamTutor);

    const enrolledBefore = new Set(before.memberships.filter((m) => m.status === 'enrolled').map((m) => m.courseId));
    const wantIds = new Set(desired.map((d) => d.courseId));
    const toAdd = desired.map((d) => d.courseId).filter((id) => !enrolledBefore.has(id));
    const toWithdraw = opts.removeMissing ? [...enrolledBefore].filter((id) => !wantIds.has(id)) : [];

    // 1) Memberships. New = insert; previously withdrawn = flip back to STUDENT (work returns).
    for (const courseId of toAdd) {
      const existing = await getLearnerCourseMembershipTx(tx, learnerId, courseId);
      if (!existing) {
        const id = await insertStudentMembershipTx(tx, { courseId, learnerId, email: learnerEmail });
        if (!id) throw new AppError('Could not enrol the learner in that course', ErrorCodes.INTERNAL_ERROR, 500);
      } else if (existing.roleId === ROLE.STUDENT) {
        continue;
      } else if (!(await reenrolCourseMembershipTx(tx, learnerId, courseId))) {
        throw new AppError(
          'This person already has another role on that course, so they cannot be enrolled as a learner',
          ErrorCodes.VALIDATION_ERROR,
          400,
          'courseId'
        );
      }
    }
    // Enrolled + withdrawn courses (after the inserts above): a tutor narrowed below keeps their withdrawn courses.
    const memberCourseIds = await listMemberCourseIds(learnerId, orgId, tx);
    // The learner's enrolled courses once this save completes (read in-tx after the inserts above, minus the courses
    // being withdrawn) — NOT just `desired`, which is a single enrolment when create applies courses one by one. A link
    // left covering none of these is removed below.
    const withdrawing = new Set(toWithdraw);
    const activeCourseIds = (await listEnrolledCourseIds(learnerId, orgId, tx)).filter((id) => !withdrawing.has(id));
    // The apprentice's named tutors: never narrowed, scoped or deleted below (decision 6a).
    const protectedTutorIds = new Set(await listProtectedNamedTutorIds(learnerId, orgId, tx));
    // A link that ends up scoped to nothing is deleted at the end (not now: a later course may hand it a course back).
    const emptied = new Map<string, string>(); // allocationId -> tutorId
    for (const courseId of toWithdraw) {
      // SEAM(appr-course-link): apprenticeships do not enrol learners on courses today (appr_programme / appr_enrolment
      // carry no course id), so removing a course from an apprentice needs no apprenticeship check and there is no rule
      // to enforce (owner decision 7a). If apprenticeships ever enrol learners on courses, revisit HERE (and in the
      // one-course switch) to refuse or warn when the course belongs to an active apprenticeship. Course withdrawal
      // never touches appr_enrolment.withdrawn_at (decision 9a).
      await withdrawCourseMembershipTx(tx, learnerId, courseId);
      const lost = await excludeCourseFromOtherLinksTx(tx, {
        learnerId,
        courseId,
        enrolledCourseIds: memberCourseIds,
        activeCourseIds,
        narrowUnscoped: false,
        protectedTutorIds
      });
      for (const l of lost) if (l.becameEmpty) emptied.set(l.allocationId, l.tutorId);
    }

    // 2) The tutor of each desired course.
    for (const d of desired) {
      const scope = await getTutorCourseScope(d.tutorId, learnerId, tx);
      const covers = scope === 'all' || (scope instanceof Set && scope.has(d.courseId));
      if (!covers) {
        const next = scope instanceof Set ? [...scope, d.courseId] : [d.courseId];
        await setTutorScopeForLearnerTx(tx, {
          organizationId: orgId,
          learnerId,
          tutorId: d.tutorId,
          scope: next,
          createdBy: actor.userId
        });
      }
      if (!covers || toAdd.includes(d.courseId)) {
        const lost = await excludeCourseFromOtherLinksTx(tx, {
          learnerId,
          courseId: d.courseId,
          exceptTutorId: d.tutorId,
          enrolledCourseIds: memberCourseIds,
          activeCourseIds,
          narrowUnscoped: true,
          protectedTutorIds
        });
        for (const l of lost) if (l.becameEmpty) emptied.set(l.allocationId, l.tutorId);
      }
    }

    // 3) Delete links left with no course (and archive their threads); then canonicalise what remains.
    const stillScoped = await listTutorLinksForLearners([learnerId], tx);
    for (const [allocationId, tutorId] of emptied) {
      if (protectedTutorIds.has(tutorId)) continue; // a named tutor's link is never deleted here
      const link = stillScoped.find((l) => l.allocationId === allocationId);
      // Keep the link if (after every step above) it still covers at least one course the learner is enrolled in.
      if (!link || !link.scoped || link.courseIds.some((id) => activeCourseIds.includes(id))) continue;
      await deleteAllocationByIdTx(tx, allocationId);
      await archiveThreadForPair(tutorId, learnerId, tx);
    }
    await canonicaliseLearnerLinksTx(tx, learnerId);

    // 4) Diff for the after-commit side effects.
    const after = await loadState(tx, orgId, learnerId);
    const covBefore = coverageByTutor(before);
    const covAfter = coverageByTutor(after);
    const tutorsWhoLost: string[] = [];
    const scopeChanges: ApplyResult['scopeChanges'] = [];
    for (const tutorId of new Set([...covBefore.keys(), ...covAfter.keys()])) {
      const b = covBefore.get(tutorId) ?? new Set<string>();
      const a = covAfter.get(tutorId) ?? new Set<string>();
      const linkBefore = before.links.find((l) => l.tutorId === tutorId);
      const linkAfter = after.links.find((l) => l.tutorId === tutorId);
      if ([...b].some((id) => !a.has(id))) tutorsWhoLost.push(tutorId);
      const scopeDiffers =
        !linkBefore ||
        !linkAfter ||
        linkBefore.scoped !== linkAfter.scoped ||
        b.size !== a.size ||
        [...a].some((id) => !b.has(id));
      if (scopeDiffers) scopeChanges.push({ tutorId, courseIds: [...a], linkRemoved: !linkAfter });
    }
    const createdLinks = after.links
      .filter((l) => !before.links.some((b) => b.tutorId === l.tutorId))
      .map((l) => ({ allocationId: l.allocationId, tutorId: l.tutorId }));
    // Links created in one transaction all share now(); stagger them so link order = course order (primary tutor).
    if (opts.staggerLinkCreatedAt && createdLinks.length > 0) {
      await tx.execute(
        sql`update tutor_allocation set created_at = clock_timestamp() where learner_id = ${learnerId} and created_at = now()`
      );
    }
    return {
      added: toAdd,
      withdrawn: toWithdraw,
      tutorsWhoLost,
      scopeChanges,
      createdLinks,
      changed: toAdd.length > 0 || toWithdraw.length > 0 || scopeChanges.length > 0
    };
  }
}

/** Best-effort: the "new course" emails for ONE new enrolment — the learner's welcome + the admins/that course's tutor. */
async function sendEnrolmentEmails(courseId: string, learnerId: string): Promise<void> {
  const [courseOrgData, learner] = await Promise.all([getCourseWithOrgData(courseId), getProfileById(learnerId)]);
  if (!courseOrgData || !learner?.email) return;
  const courseName = courseOrgData.courseTitle || '';
  const orgName = courseOrgData.orgName || 'Gecko Programmes';
  const branding = buildEmailBranding({
    name: courseOrgData.orgName,
    avatarUrl: courseOrgData.orgAvatarUrl,
    theme: courseOrgData.orgTheme
  });
  const loginUrl = getDashboardBaseUrl({
    siteName: courseOrgData.orgSiteName,
    customDomain: courseOrgData.orgCustomDomain,
    isCustomDomainVerified: courseOrgData.orgIsCustomDomainVerified
  });
  try {
    await enqueueTransactionalEmail('studentCourseWelcome', {
      to: learner.email,
      fields: {
        orgName,
        courseName,
        loginUrl,
        customMessage: courseOrgData.welcomeEmailMessage ?? undefined,
        branding
      },
      from: buildEmailFromName(`${orgName} (via Gecko Programmes)`),
      idempotencyKey: `course-people-student-welcome:${courseId}:${learner.email}`,
      ics: await getWelcomeSessionIcs(courseId),
      preference: { organizationId: courseOrgData.orgId, recipientProfileId: learnerId }
    });
  } catch (error) {
    console.error('[learner-courses] failed to enqueue the student welcome email:', error);
  }
  // Admins + the tutor(s) covering THIS course for the learner (allocation is already committed).
  const teacherEmails = await getStudentJoinedRecipientEmails(courseId, learnerId);
  const studentName = learner.fullname;
  if (teacherEmails.length > 0 && studentName) {
    try {
      await enqueueTransactionalEmail('teacherStudentJoined', {
        to: teacherEmails,
        fields: { courseName, studentName, studentEmail: learner.email, branding },
        from: buildEmailFromName('Gecko Programmes'),
        idempotencyKey: `course-people-teacher-joined:${courseId}:${learner.email}`,
        preference: { organizationId: courseOrgData.orgId }
      });
    } catch (error) {
      console.error('[learner-courses] failed to enqueue the teacher notification email:', error);
    }
  }
}

/** Everything that must NEVER fail the request: compliance records, bell clean-up, audit, emails. */
async function afterCommit(
  actor: Extract<Actor, { authenticated: true }>,
  learnerId: string,
  result: ApplyResult,
  notify: boolean
): Promise<void> {
  const step = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      console.error(`[learner-courses] ${label} failed (the change is already saved):`, error);
    }
  };

  if (result.added.length > 0) {
    await step('compliance records', () => ensureComplianceEnrollmentRecordsForProfiles(result.added, [learnerId]));
  }
  for (const tutorId of result.tutorsWhoLost) {
    await step('clear tutor notifications', () => markTutorNotificationsReadForLearners(tutorId, [learnerId]));
  }
  for (const link of result.createdLinks) {
    await step('audit allocation.created', () =>
      recordAudit({
        actor,
        action: AUDIT_ACTIONS.ALLOCATION_CREATED,
        entityType: 'allocation',
        entityId: link.allocationId,
        metadata: { tutorId: link.tutorId, learnerId } // ids only
      })
    );
  }
  for (const courseId of result.added) {
    await step('audit enrolment.added', () =>
      recordAudit({
        actor,
        action: AUDIT_ACTIONS.ENROLMENT_ADDED,
        entityType: 'enrolment',
        entityId: learnerId,
        metadata: { learnerId, courseId }
      })
    );
  }
  for (const courseId of result.withdrawn) {
    await step('audit enrolment.withdrawn', () =>
      recordAudit({
        actor,
        action: AUDIT_ACTIONS.ENROLMENT_WITHDRAWN,
        entityType: 'enrolment',
        entityId: learnerId,
        metadata: { learnerId, courseId }
      })
    );
  }
  for (const c of result.scopeChanges) {
    await step('audit allocation.scope_changed', () =>
      recordAudit({
        actor,
        action: AUDIT_ACTIONS.ALLOCATION_SCOPE_CHANGED,
        entityType: 'allocation',
        entityId: learnerId,
        metadata: { learnerId, tutorId: c.tutorId, courseIds: c.courseIds, linkRemoved: c.linkRemoved }
      })
    );
  }
  if (notify) {
    for (const courseId of result.added) await step('enrolment emails', () => sendEnrolmentEmails(courseId, learnerId));
  }
}

/**
 * Declaratively set a learner's courses (each with its tutor). Idempotent: a repeat of the same request is a no-op.
 * 409 when the learner changed since `version` was read. Returns the fresh view (new version). Admin.
 */
export async function setLearnerCourses(
  actor: Actor,
  memberId: number,
  input: SetLearnerCoursesInput
): Promise<LearnerCoursesView> {
  assertAdmin(actor);
  const { profileId } = await resolveLearner(actor, memberId);
  const learner = await getProfileById(profileId);

  const result = await applyLearnerCourses(actor, profileId, learner?.email ?? null, input.courses, {
    removeMissing: true,
    version: input.version,
    requireTeamTutor: true
  });
  if (result.changed) await afterCommit(actor, profileId, result, true);

  return buildView(actor.orgId, memberId, profileId, db);
}

/**
 * Create-learner: enrol a brand-new learner into the given courses with their tutors, additively, ALL in one
 * transaction (all-or-nothing once the account exists). Links are created in course order, so the FIRST course's tutor
 * is the oldest link = the learner's primary tutor. No emails — unchanged from the single-course flow.
 * `requireTeamTutor` is false only for the legacy single `courseId` + `tutorId` body. A failure says the account
 * already exists and which courses were not applied.
 */
export async function enrolNewLearner(
  actor: Actor,
  learnerId: string,
  learnerEmail: string | null,
  enrolments: LearnerEnrolmentInput[],
  requireTeamTutor: boolean
): Promise<void> {
  assertAdmin(actor);
  let result: ApplyResult;
  try {
    result = await runInTransaction(async (tx) => {
      const merged: ApplyResult = {
        added: [],
        withdrawn: [],
        tutorsWhoLost: [],
        scopeChanges: [],
        createdLinks: [],
        changed: false
      };
      const scopeByTutor = new Map<string, ApplyResult['scopeChanges'][number]>();
      for (const e of enrolments) {
        const r = await applyInTx(tx, actor, learnerId, learnerEmail, [e], {
          removeMissing: false,
          requireTeamTutor,
          staggerLinkCreatedAt: true
        });
        merged.added.push(...r.added);
        merged.tutorsWhoLost.push(...r.tutorsWhoLost);
        merged.createdLinks.push(...r.createdLinks);
        for (const c of r.scopeChanges) scopeByTutor.set(c.tutorId, c);
      }
      merged.scopeChanges = [...scopeByTutor.values()];
      merged.changed = true;
      return merged;
    });
  } catch (error) {
    // The account already exists (created before this step) — tell the admin exactly what was and wasn't applied.
    let titles: string[] = enrolments.map((e) => e.courseId);
    try {
      const options = new Map((await listOrgCourseOptions(actor.orgId)).map((o) => [o.courseId, o.title] as const));
      titles = enrolments.map((e) => options.get(e.courseId) ?? e.courseId);
    } catch {
      /* ids are fine */
    }
    const reason = error instanceof Error ? error.message : 'Unknown error';
    const message = `The learner account was created (id ${learnerId}) but their courses could not be applied: ${reason}. Courses not applied: ${titles.join(', ')}. Add them from Manage courses.`;
    if (error instanceof AppError) throw new AppError(message, error.code, error.statusCode);
    throw new AppError(message, ErrorCodes.INTERNAL_ERROR, 500);
  }
  result.tutorsWhoLost = [];
  await afterCommit(actor, learnerId, result, false);
}

/**
 * Pre-flight for create-learner (before the account exists, so a bad id leaves no orphan): every course must be a
 * published course of this org, every tutor an ACTIVE tutor of this org (and on the course team when required).
 */
export async function validateNewLearnerEnrolments(
  actor: Actor,
  enrolments: LearnerEnrolmentInput[],
  requireTeamTutor: boolean
): Promise<void> {
  assertAdmin(actor);
  const empty: LearnerState = { memberships: [], links: [] };
  for (const e of enrolments) {
    const target = await getCourseEnrolmentTarget(e.courseId);
    if (!target || target.orgId !== actor.orgId) {
      throw new AppError('Course not found', ErrorCodes.NOT_FOUND, 404, 'courseId');
    }
  }
  await validateDesired(db, actor.orgId, enrolments, empty, requireTeamTutor);
}

// ── Course team ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface CourseTeamResult {
  courseId: string;
  /** false = the tutor was already on the team (idempotent no-op). */
  added: boolean;
  teamTutors: CourseTutorRef[];
}

/** Add an existing ACTIVE org tutor to a course's team (idempotent). Cross-org / unknown course = 404. Admin. */
export async function addTutorToCourseTeam(actor: Actor, courseId: string, tutorId: string): Promise<CourseTeamResult> {
  assertAdmin(actor);
  const target = await getCourseEnrolmentTarget(courseId);
  if (!target || target.orgId !== actor.orgId) throw new AppError('Course not found', ErrorCodes.NOT_FOUND, 404);
  const tutor = await getOrgMemberRoleAndStatus(actor.orgId, tutorId);
  if (tutor?.roleId !== ROLE.TUTOR) {
    throw new AppError('The selected person is not a tutor in this organization', ErrorCodes.VALIDATION_ERROR, 400);
  }
  if (tutor.status !== 'ACTIVE') {
    throw new AppError('The selected tutor is not active', ErrorCodes.VALIDATION_ERROR, 400);
  }
  const profile = await getProfileById(tutorId);
  const { added } = await runInTransaction((tx) =>
    addTutorToCourseTeamTx(tx, { courseId, tutorId, email: profile?.email ?? null })
  );
  if (added) {
    try {
      await recordAudit({
        actor,
        action: AUDIT_ACTIONS.USER_STATUS_CHANGED,
        entityType: 'user',
        entityId: tutorId,
        metadata: { course_team_added: courseId }
      });
    } catch (error) {
      console.error('[learner-courses] failed to audit the course-team add (already done):', error);
    }
  }
  const team = (await listCourseTeamTutors([courseId])).get(courseId) ?? [];
  return { courseId, added, teamTutors: team.map(teamRef) };
}
