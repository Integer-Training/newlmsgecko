import * as schema from '@db/schema';

import {
  and,
  db,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  ne,
  sql,
  withReportTimeout,
  type DbOrTxClient,
  type SQL
} from '@db/drizzle';
import { PASSING_RESULTS } from '@cio/utils/constants';

// PearlLMS admin dashboard — org-wide aggregate reads. CRITICAL: these are scoped by the org member set
// (organizationmember roleId) and the course→group.organizationId join, NOT by tutor_allocation — so they
// cover EVERY learner/course in the org, not just allocated ones. Read-only; no PII beyond names/emails the
// admin already sees. Roles: ADMIN=1, TUTOR=2, STUDENT=3, MANAGER=4.

const ROLE_STUDENT = 3;
const ROLE_TUTOR = 2;
const asInt = sql<number>`cast(count(*) as int)`;

/** `<col> <> ALL(PASSING_RESULTS)` as a bound-parameter list — the SQL twin of !isPassingResult(), no hard-coded 'PASS'. */
function notPassing(col: unknown): SQL {
  return sql`${col} not in (${sql.join(
    PASSING_RESULTS.map((r) => sql`${r}`),
    sql`, `
  )})`;
}

export interface OrgMemberRosterRow {
  learnerId: string;
  name: string | null;
  email: string | null;
  status: string;
}

/** Every STUDENT org member (id + name + email + status) — the org-wide learner roster. */
export async function listOrgLearners(orgId: string, client: DbOrTxClient = db): Promise<OrgMemberRosterRow[]> {
  const rows = await client
    .selectDistinct({
      learnerId: schema.profile.id,
      name: schema.profile.fullname,
      email: schema.profile.email,
      status: schema.profile.status
    })
    .from(schema.organizationmember)
    .innerJoin(schema.profile, eq(schema.profile.id, schema.organizationmember.profileId))
    .where(and(eq(schema.organizationmember.organizationId, orgId), eq(schema.organizationmember.roleId, ROLE_STUDENT)))
    .orderBy(schema.profile.fullname);
  return rows as OrgMemberRosterRow[];
}

/** Every TUTOR org member (id + name + email). */
export async function listOrgTutorMembers(orgId: string, client: DbOrTxClient = db) {
  return client
    .selectDistinct({ tutorId: schema.profile.id, name: schema.profile.fullname, email: schema.profile.email })
    .from(schema.organizationmember)
    .innerJoin(schema.profile, eq(schema.profile.id, schema.organizationmember.profileId))
    .where(and(eq(schema.organizationmember.organizationId, orgId), eq(schema.organizationmember.roleId, ROLE_TUTOR)))
    .orderBy(schema.profile.fullname);
}

export interface RoleStatusCount {
  roleId: number;
  status: string;
  count: number;
}

/** Member counts grouped by role × profile status — one query behind the headline role/status tiles. */
export async function getMemberRoleStatusCounts(orgId: string, client: DbOrTxClient = db): Promise<RoleStatusCount[]> {
  const rows = await client
    .select({ roleId: schema.organizationmember.roleId, status: schema.profile.status, count: asInt })
    .from(schema.organizationmember)
    .innerJoin(schema.profile, eq(schema.profile.id, schema.organizationmember.profileId))
    .where(eq(schema.organizationmember.organizationId, orgId))
    .groupBy(schema.organizationmember.roleId, schema.profile.status);
  return rows.map((r) => ({ roleId: Number(r.roleId), status: r.status, count: Number(r.count) }));
}

/** Count of PUBLISHED courses in the org. */
export async function getPublishedCourseCount(orgId: string, client: DbOrTxClient = db): Promise<number> {
  const [row] = await client
    .select({ count: asInt })
    .from(schema.course)
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        eq(schema.course.isPublished, true),
        ne(schema.course.status, 'DELETED')
      )
    );
  return Number(row?.count ?? 0);
}

/** Published vs draft course counts for the org (one grouped query). */
export async function getCourseCounts(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ published: number; draft: number }> {
  const rows = await client
    .select({ isPublished: schema.course.isPublished, count: asInt })
    .from(schema.course)
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(and(eq(schema.group.organizationId, orgId), ne(schema.course.status, 'DELETED')))
    .groupBy(schema.course.isPublished);
  let published = 0;
  let draft = 0;
  for (const r of rows) {
    if (r.isPublished) published += Number(r.count);
    else draft += Number(r.count);
  }
  return { published, draft };
}

export interface MonthCount {
  month: number; // 1-12
  count: number;
}

// ── Completions / certificates / time-to-complete (PearlLMS reports) ─────────────────────────────

/** Course completions per calendar month for a year (the completions-over-time chart). */
async function getCompletionsTrendImpl(orgId: string, year: number, client: DbOrTxClient = db): Promise<MonthCount[]> {
  const rows = await client
    .select({
      month: sql<number>`cast(extract(month from ${schema.courseCompletion.completedAt}) as int)`,
      count: asInt
    })
    .from(schema.courseCompletion)
    .innerJoin(schema.course, eq(schema.course.id, schema.courseCompletion.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        ne(schema.course.status, 'DELETED'),
        sql`extract(year from ${schema.courseCompletion.completedAt}) = ${year}`
      )
    )
    .groupBy(sql`extract(month from ${schema.courseCompletion.completedAt})`);
  return fillMonths(rows.map((r) => ({ month: Number(r.month), count: Number(r.count) })));
}

/** Heavy org-wide aggregate: capped by a transaction-local statement_timeout (see `withReportTimeout`). */
export function getCompletionsTrend(orgId: string, year: number, client: DbOrTxClient = db): Promise<MonthCount[]> {
  return withReportTimeout(client, (c) => getCompletionsTrendImpl(orgId, year, c));
}

/** Completion totals: overall, this calendar month, and per course (org-scoped). */
async function getCompletionStatsImpl(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ total: number; thisMonth: number; byCourse: { courseId: string; count: number }[] }> {
  const byCourseRows = await client
    .select({ courseId: schema.courseCompletion.courseId, count: asInt })
    .from(schema.courseCompletion)
    .innerJoin(schema.course, eq(schema.course.id, schema.courseCompletion.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(and(eq(schema.group.organizationId, orgId), ne(schema.course.status, 'DELETED')))
    .groupBy(schema.courseCompletion.courseId);
  const byCourse = byCourseRows.map((r) => ({ courseId: r.courseId, count: Number(r.count) }));
  const total = byCourse.reduce((n, c) => n + c.count, 0);
  const [tm] = await client
    .select({ count: asInt })
    .from(schema.courseCompletion)
    .innerJoin(schema.course, eq(schema.course.id, schema.courseCompletion.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        ne(schema.course.status, 'DELETED'),
        gte(schema.courseCompletion.completedAt, sql`date_trunc('month', now())`)
      )
    );
  return { total, thisMonth: Number(tm?.count ?? 0), byCourse };
}

/** Heavy org-wide aggregate: capped by a transaction-local statement_timeout (see `withReportTimeout`). */
export function getCompletionStats(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ total: number; thisMonth: number; byCourse: { courseId: string; count: number }[] }> {
  return withReportTimeout(client, (c) => getCompletionStatsImpl(orgId, c));
}

/** Certificates earned in the org (groupmember.certificateEarnedAt): total + this calendar month. */
export async function getCertificateStats(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ total: number; thisMonth: number }> {
  const [totalRow] = await client
    .select({ count: asInt })
    .from(schema.groupmember)
    .innerJoin(schema.group, eq(schema.group.id, schema.groupmember.groupId))
    .where(and(eq(schema.group.organizationId, orgId), sql`${schema.groupmember.certificateEarnedAt} is not null`));
  const [tmRow] = await client
    .select({ count: asInt })
    .from(schema.groupmember)
    .innerJoin(schema.group, eq(schema.group.id, schema.groupmember.groupId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        gte(schema.groupmember.certificateEarnedAt, sql`date_trunc('month', now())`)
      )
    );
  return { total: Number(totalRow?.count ?? 0), thisMonth: Number(tmRow?.count ?? 0) };
}

/** Average days from enrolment (groupmember.createdAt) to course completion — org-wide + per course. */
async function getTimeToCompleteStatsImpl(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ avgDays: number | null; byCourse: { courseId: string; avgDays: number }[] }> {
  const daysExpr = sql<number>`avg(extract(epoch from (${schema.courseCompletion.completedAt} - ${schema.groupmember.createdAt})) / 86400.0)`;
  const base = () =>
    client
      .select({ courseId: schema.courseCompletion.courseId, avgDays: daysExpr })
      .from(schema.courseCompletion)
      .innerJoin(schema.course, eq(schema.course.id, schema.courseCompletion.courseId))
      .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
      .innerJoin(
        schema.groupmember,
        and(
          eq(schema.groupmember.groupId, schema.course.groupId),
          eq(schema.groupmember.profileId, schema.courseCompletion.learnerId),
          eq(schema.groupmember.roleId, ROLE_STUDENT)
        )
      )
      .where(and(eq(schema.group.organizationId, orgId), ne(schema.course.status, 'DELETED')));
  const byCourseRows = await base().groupBy(schema.courseCompletion.courseId);
  const [overallRow] = await client
    .select({ avgDays: daysExpr })
    .from(schema.courseCompletion)
    .innerJoin(schema.course, eq(schema.course.id, schema.courseCompletion.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .innerJoin(
      schema.groupmember,
      and(
        eq(schema.groupmember.groupId, schema.course.groupId),
        eq(schema.groupmember.profileId, schema.courseCompletion.learnerId),
        eq(schema.groupmember.roleId, ROLE_STUDENT)
      )
    )
    .where(and(eq(schema.group.organizationId, orgId), ne(schema.course.status, 'DELETED')));
  const round1 = (n: number) => Math.round(n * 10) / 10;
  return {
    avgDays: overallRow?.avgDays != null ? round1(Number(overallRow.avgDays)) : null,
    byCourse: byCourseRows
      .filter((r) => r.avgDays != null)
      .map((r) => ({ courseId: r.courseId, avgDays: round1(Number(r.avgDays)) }))
  };
}

/** Heavy org-wide aggregate: capped by a transaction-local statement_timeout (see `withReportTimeout`). */
export function getTimeToCompleteStats(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ avgDays: number | null; byCourse: { courseId: string; avgDays: number }[] }> {
  return withReportTimeout(client, (c) => getTimeToCompleteStatsImpl(orgId, c));
}

/** New enrolments (groupmember STUDENT) per calendar month for a year — the enrolment-trend bar chart. */
export async function getEnrollmentTrend(
  orgId: string,
  year: number,
  client: DbOrTxClient = db
): Promise<MonthCount[]> {
  const rows = await client
    .select({ month: sql<number>`cast(extract(month from ${schema.groupmember.createdAt}) as int)`, count: asInt })
    .from(schema.groupmember)
    .innerJoin(schema.group, eq(schema.group.id, schema.groupmember.groupId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        eq(schema.groupmember.roleId, ROLE_STUDENT),
        sql`extract(year from ${schema.groupmember.createdAt}) = ${year}`
      )
    )
    .groupBy(sql`extract(month from ${schema.groupmember.createdAt})`);
  return fillMonths(rows.map((r) => ({ month: Number(r.month), count: Number(r.count) })));
}

/** Coursework submissions per calendar month for a year — the submissions-over-time chart. */
async function getSubmissionsOverTimeImpl(
  orgId: string,
  year: number,
  client: DbOrTxClient = db
): Promise<MonthCount[]> {
  const rows = await client
    .select({
      month: sql<number>`cast(extract(month from ${schema.courseworkSubmission.submittedAt}) as int)`,
      count: asInt
    })
    .from(schema.courseworkSubmission)
    .innerJoin(schema.course, eq(schema.course.id, schema.courseworkSubmission.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        ne(schema.course.status, 'DELETED'),
        sql`extract(year from ${schema.courseworkSubmission.submittedAt}) = ${year}`
      )
    )
    .groupBy(sql`extract(month from ${schema.courseworkSubmission.submittedAt})`);
  return fillMonths(rows.map((r) => ({ month: Number(r.month), count: Number(r.count) })));
}

/** Heavy org-wide aggregate: capped by a transaction-local statement_timeout (see `withReportTimeout`). */
export function getSubmissionsOverTime(orgId: string, year: number, client: DbOrTxClient = db): Promise<MonthCount[]> {
  return withReportTimeout(client, (c) => getSubmissionsOverTimeImpl(orgId, year, c));
}

/** Org-wide study seconds per 'YYYY-MM', all learners summed — the study-hours area chart source. */
async function getOrgStudyHoursMonthlyImpl(
  orgId: string,
  year: number,
  client: DbOrTxClient = db
): Promise<{ yearMonth: string; seconds: number }[]> {
  const rows = await client
    .select({
      yearMonth: schema.unitTimeMonthly.yearMonth,
      seconds: sql<number>`cast(sum(${schema.unitTimeMonthly.seconds}) as bigint)`
    })
    .from(schema.unitTimeMonthly)
    .innerJoin(
      schema.organizationmember,
      and(
        eq(schema.organizationmember.profileId, schema.unitTimeMonthly.learnerId),
        eq(schema.organizationmember.organizationId, orgId),
        eq(schema.organizationmember.roleId, ROLE_STUDENT)
      )
    )
    .where(sql`${schema.unitTimeMonthly.yearMonth} like ${`${year}-%`}`)
    .groupBy(schema.unitTimeMonthly.yearMonth);
  return rows.map((r) => ({ yearMonth: r.yearMonth, seconds: Number(r.seconds) }));
}

/** Heavy org-wide aggregate: capped by a transaction-local statement_timeout (see `withReportTimeout`). */
export function getOrgStudyHoursMonthly(
  orgId: string,
  year: number,
  client: DbOrTxClient = db
): Promise<{ yearMonth: string; seconds: number }[]> {
  return withReportTimeout(client, (c) => getOrgStudyHoursMonthlyImpl(orgId, year, c));
}

export interface OnlineUserRow {
  userId: string;
  name: string | null;
  email: string | null;
  roleId: number;
  lastActive: string;
}

/** Org members whose session was refreshed within `minutes` — the near-live "Online now" panel. */
export async function getOnlineOrgMembers(
  orgId: string,
  minutes: number,
  client: DbOrTxClient = db
): Promise<OnlineUserRow[]> {
  const cutoff = new Date(Date.now() - minutes * 60_000).toISOString();
  const rows = await client
    .select({
      userId: schema.profile.id,
      name: schema.profile.fullname,
      email: schema.profile.email,
      roleId: schema.organizationmember.roleId,
      lastActive: sql<string>`max(${schema.session.updatedAt})`
    })
    .from(schema.session)
    .innerJoin(schema.profile, eq(schema.profile.id, schema.session.userId))
    .innerJoin(schema.organizationmember, eq(schema.organizationmember.profileId, schema.profile.id))
    .where(
      and(eq(schema.organizationmember.organizationId, orgId), gte(schema.session.updatedAt, sql`${cutoff}::timestamp`))
    )
    .groupBy(schema.profile.id, schema.profile.fullname, schema.profile.email, schema.organizationmember.roleId)
    .orderBy(desc(sql`max(${schema.session.updatedAt})`));
  return rows.map((r) => ({ ...r, roleId: Number(r.roleId) })) as OnlineUserRow[];
}

export interface StatusCount {
  status: string;
  count: number;
}

/** Registration/onboarding funnel — count per status (pending | approved | rejected). */
export async function getRegistrationFunnel(orgId: string, client: DbOrTxClient = db): Promise<StatusCount[]> {
  const rows = await client
    .select({ status: schema.registration.status, count: asInt })
    .from(schema.registration)
    .where(eq(schema.registration.organizationId, orgId))
    .groupBy(schema.registration.status);
  return rows.map((r) => ({ status: r.status, count: Number(r.count) }));
}

/** ID-verification status breakdown across the org's learners (only learners with a row are counted). */
export async function getIdVerificationBreakdown(orgId: string, client: DbOrTxClient = db): Promise<StatusCount[]> {
  const rows = await client
    .select({ status: schema.idVerification.status, count: asInt })
    .from(schema.idVerification)
    .innerJoin(
      schema.organizationmember,
      and(
        eq(schema.organizationmember.profileId, schema.idVerification.learnerId),
        eq(schema.organizationmember.organizationId, orgId),
        eq(schema.organizationmember.roleId, ROLE_STUDENT)
      )
    )
    .groupBy(schema.idVerification.status);
  return rows.map((r) => ({ status: r.status, count: Number(r.count) }));
}

/** Org messaging load — total threads, active (non-archived) threads, messages in the last 7 days. */
export async function getOrgMessagingStats(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ totalThreads: number; activeThreads: number; messagesLast7d: number }> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [threads, messages] = await Promise.all([
    client
      .select({
        total: asInt,
        active: sql<number>`cast(count(*) filter (where ${schema.messageThread.archivedAt} is null) as int)`
      })
      .from(schema.messageThread)
      .where(eq(schema.messageThread.organizationId, orgId)),
    client
      .select({ count: asInt })
      .from(schema.message)
      .innerJoin(schema.messageThread, eq(schema.messageThread.id, schema.message.threadId))
      .where(
        and(
          eq(schema.messageThread.organizationId, orgId),
          gte(schema.message.createdAt, sql`${sevenDaysAgo}::timestamp`)
        )
      )
  ]);
  return {
    totalThreads: Number(threads[0]?.total ?? 0),
    activeThreads: Number(threads[0]?.active ?? 0),
    messagesLast7d: Number(messages[0]?.count ?? 0)
  };
}

/** Count of live (non-archived, non-deleted) broadcasts in the org. */
export async function getActiveBroadcastCount(orgId: string, client: DbOrTxClient = db): Promise<number> {
  const [row] = await client
    .select({ count: asInt })
    .from(schema.announcement)
    .where(
      and(
        eq(schema.announcement.organizationId, orgId),
        isNull(schema.announcement.archivedAt),
        isNull(schema.announcement.deletedAt)
      )
    );
  return Number(row?.count ?? 0);
}

export interface OrgCourseRow {
  courseId: string;
  title: string;
  isPublished: boolean;
  enrolled: number;
}

/** Every course in the org with its enrolled STUDENT count — the base of the Course Overview table. */
export async function getOrgCoursesWithEnrolment(orgId: string, client: DbOrTxClient = db): Promise<OrgCourseRow[]> {
  const rows = await client
    .select({
      courseId: schema.course.id,
      title: schema.course.title,
      isPublished: schema.course.isPublished,
      enrolled: sql<number>`cast(count(distinct ${schema.groupmember.profileId}) filter (where ${schema.groupmember.roleId} = ${ROLE_STUDENT}) as int)`
    })
    .from(schema.course)
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .leftJoin(schema.groupmember, eq(schema.groupmember.groupId, schema.group.id))
    .where(and(eq(schema.group.organizationId, orgId), ne(schema.course.status, 'DELETED')))
    .groupBy(schema.course.id, schema.course.title, schema.course.isPublished)
    .orderBy(desc(sql`count(distinct ${schema.groupmember.profileId})`));
  return rows.map((r) => ({ ...r, isPublished: !!r.isPublished, enrolled: Number(r.enrolled) })) as OrgCourseRow[];
}

/** Enrolled STUDENT ids per course (org-scoped) — feeds per-course active-in-30d via a last-seen map. */
export async function getCourseEnrolledLearnerIds(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ courseId: string; learnerId: string }[]> {
  const rows = await client
    .selectDistinct({ courseId: schema.course.id, learnerId: schema.groupmember.profileId })
    .from(schema.course)
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .innerJoin(
      schema.groupmember,
      and(eq(schema.groupmember.groupId, schema.group.id), eq(schema.groupmember.roleId, ROLE_STUDENT))
    )
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        sql`${schema.groupmember.profileId} is not null`,
        ne(schema.course.status, 'DELETED')
      )
    );
  return rows.filter((r) => !!r.learnerId).map((r) => ({ courseId: r.courseId, learnerId: r.learnerId as string }));
}

/** lesson→course pairs for a set of courses (lesson ⨝ course_section) — for per-course assessment counts. */
export async function getLessonCoursePairs(
  courseIds: string[],
  client: DbOrTxClient = db
): Promise<{ lessonId: string; courseId: string }[]> {
  if (courseIds.length === 0) return [];
  const rows = await client
    .select({ lessonId: schema.lesson.id, courseId: schema.courseSection.courseId })
    .from(schema.lesson)
    .innerJoin(schema.courseSection, eq(schema.courseSection.id, schema.lesson.sectionId))
    .where(inArray(schema.courseSection.courseId, courseIds));
  return rows.filter((r): r is { lessonId: string; courseId: string } => !!r.courseId);
}

// ── Referrals / failing report (PearlLMS — admin-only) ───────────────────────────────────────────
// A "refer" = a coursework_result with kind='verdict' and a NON-passing result. Passing is config-driven
// (PASSING_RESULTS in @cio/utils); the SQL binds that same list as parameters (`result NOT IN ($passing)`), so a new
// passing grade needs no query change. Each
// resubmission is its own submission version with its own result row, so counting result rows counts
// referral EVENTS across the whole resubmission history. All org-scoped via course→group.organizationId.
// `recorded_by` is the GRADER (the tutor/admin who entered the verdict); it is null when that profile was
// later deleted (FK on delete set null) — surfaced as a "Removed grader" bucket upstream.

export interface ReferralTutorRow {
  tutorId: string | null;
  name: string | null;
  learnersReferred: number;
  totalRefers: number;
  totalGraded: number;
}

/**
 * Per-GRADER referral breakdown (grouped by who ENTERED the Refer). `totalGraded` counts ALL their verdicts
 * (Pass + Refer) in the org so a refer-rate can be derived; `totalRefers` / `learnersReferred` are the
 * non-passing slice. Every grader with ≥1 verdict appears (incl. the null "removed grader" bucket) — the
 * service filters to those who actually referred.
 */
export async function getReferralTutorBreakdown(orgId: string, client: DbOrTxClient = db): Promise<ReferralTutorRow[]> {
  const rows = await client
    .select({
      tutorId: schema.courseworkResult.recordedBy,
      name: schema.profile.fullname,
      learnersReferred: sql<number>`cast(count(distinct ${schema.courseworkSubmission.learnerId}) filter (where ${notPassing(schema.courseworkResult.result)}) as int)`,
      totalRefers: sql<number>`cast(count(*) filter (where ${notPassing(schema.courseworkResult.result)}) as int)`,
      totalGraded: asInt
    })
    .from(schema.courseworkResult)
    .innerJoin(schema.courseworkSubmission, eq(schema.courseworkSubmission.id, schema.courseworkResult.submissionId))
    .innerJoin(schema.course, eq(schema.course.id, schema.courseworkSubmission.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .leftJoin(schema.profile, eq(schema.profile.id, schema.courseworkResult.recordedBy))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        ne(schema.course.status, 'DELETED'),
        eq(schema.courseworkResult.kind, 'verdict'),
        sql`${schema.courseworkResult.result} is not null`
      )
    )
    .groupBy(schema.courseworkResult.recordedBy, schema.profile.fullname);
  return rows.map((r) => ({
    tutorId: r.tutorId,
    name: r.name,
    learnersReferred: Number(r.learnersReferred),
    totalRefers: Number(r.totalRefers),
    totalGraded: Number(r.totalGraded)
  }));
}

export interface ReferralLearnerRow {
  learnerId: string;
  name: string | null;
  timesReferred: number;
  unitsReferred: number;
}

/**
 * Per-LEARNER historical referral count (every Refer across all versions) + the number of DISTINCT units
 * they were referred on. Only learners with ≥1 Refer appear.
 */
export async function getReferralLearnerBreakdown(
  orgId: string,
  client: DbOrTxClient = db
): Promise<ReferralLearnerRow[]> {
  const rows = await client
    .select({
      learnerId: schema.courseworkSubmission.learnerId,
      name: schema.profile.fullname,
      timesReferred: asInt,
      unitsReferred: sql<number>`cast(count(distinct ${schema.courseworkSubmission.lessonId}) as int)`
    })
    .from(schema.courseworkResult)
    .innerJoin(schema.courseworkSubmission, eq(schema.courseworkSubmission.id, schema.courseworkResult.submissionId))
    .innerJoin(schema.course, eq(schema.course.id, schema.courseworkSubmission.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .leftJoin(schema.profile, eq(schema.profile.id, schema.courseworkSubmission.learnerId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        ne(schema.course.status, 'DELETED'),
        eq(schema.courseworkResult.kind, 'verdict'),
        sql`${schema.courseworkResult.result} is not null and ${notPassing(schema.courseworkResult.result)}`
      )
    )
    .groupBy(schema.courseworkSubmission.learnerId, schema.profile.fullname);
  return rows.map((r) => ({
    learnerId: r.learnerId,
    name: r.name,
    timesReferred: Number(r.timesReferred),
    unitsReferred: Number(r.unitsReferred)
  }));
}

/**
 * Learners' CURRENTLY-open refers. For each (learner, unit, assessment item) the LATEST final verdict is
 * taken (highest version wins, via DISTINCT ON) and counted only when it is still a Refer — a later Pass
 * resolves it and drops it from the count. Returns learnerId → openRefers, only for learners with ≥1 open.
 */
export async function getLearnerOpenReferCounts(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ learnerId: string; openRefers: number }[]> {
  const latest = client
    .selectDistinctOn(
      [
        schema.courseworkSubmission.learnerId,
        schema.courseworkSubmission.lessonId,
        schema.courseworkSubmission.assessmentKey
      ],
      {
        learnerId: schema.courseworkSubmission.learnerId,
        result: schema.courseworkResult.result
      }
    )
    .from(schema.courseworkSubmission)
    .innerJoin(
      schema.courseworkResult,
      and(
        eq(schema.courseworkResult.submissionId, schema.courseworkSubmission.id),
        eq(schema.courseworkResult.kind, 'verdict')
      )
    )
    .innerJoin(schema.course, eq(schema.course.id, schema.courseworkSubmission.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        ne(schema.course.status, 'DELETED'),
        eq(schema.courseworkSubmission.submissionType, 'final'),
        sql`${schema.courseworkResult.result} is not null`
      )
    )
    .orderBy(
      schema.courseworkSubmission.learnerId,
      schema.courseworkSubmission.lessonId,
      schema.courseworkSubmission.assessmentKey,
      desc(schema.courseworkSubmission.version)
    )
    .as('latest_final_verdict');
  // The DISTINCT ON rows are counted in SQL (one row per referred learner back, not one per assessment item).
  const open = sql<number>`cast(count(*) filter (where ${notPassing(latest.result)}) as int)`;
  const rows = await client
    .select({ learnerId: latest.learnerId, openRefers: open })
    .from(latest)
    .groupBy(latest.learnerId)
    .having(sql`count(*) filter (where ${notPassing(latest.result)}) > 0`);
  return rows.map((r) => ({ learnerId: r.learnerId, openRefers: Number(r.openRefers) }));
}

export interface ReferralLastRow {
  learnerId: string;
  lastReferredAt: string;
  lastReferredById: string | null;
  lastReferredByName: string | null;
}

/** Per-learner MOST-RECENT refer (who entered it + when) — backs the "last referred by" column. */
export async function getLearnerLastReferral(orgId: string, client: DbOrTxClient = db): Promise<ReferralLastRow[]> {
  const rows = await client
    .selectDistinctOn([schema.courseworkSubmission.learnerId], {
      learnerId: schema.courseworkSubmission.learnerId,
      lastReferredAt: schema.courseworkResult.recordedAt,
      lastReferredById: schema.courseworkResult.recordedBy,
      lastReferredByName: schema.profile.fullname
    })
    .from(schema.courseworkResult)
    .innerJoin(schema.courseworkSubmission, eq(schema.courseworkSubmission.id, schema.courseworkResult.submissionId))
    .innerJoin(schema.course, eq(schema.course.id, schema.courseworkSubmission.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .leftJoin(schema.profile, eq(schema.profile.id, schema.courseworkResult.recordedBy))
    .where(
      and(
        eq(schema.group.organizationId, orgId),
        ne(schema.course.status, 'DELETED'),
        eq(schema.courseworkResult.kind, 'verdict'),
        sql`${schema.courseworkResult.result} is not null and ${notPassing(schema.courseworkResult.result)}`
      )
    )
    .orderBy(schema.courseworkSubmission.learnerId, desc(schema.courseworkResult.recordedAt));
  return rows.map((r) => ({
    learnerId: r.learnerId,
    lastReferredAt: r.lastReferredAt,
    lastReferredById: r.lastReferredById,
    lastReferredByName: r.lastReferredByName
  }));
}

/** Fill a sparse month list (1-12) with zeros so charts always have 12 points. */
function fillMonths(rows: MonthCount[]): MonthCount[] {
  const map = new Map(rows.map((r) => [r.month, r.count]));
  return Array.from({ length: 12 }, (_, i) => ({ month: i + 1, count: map.get(i + 1) ?? 0 }));
}

export interface UnallocatedLearnerRow {
  learnerId: string;
  name: string | null;
  email: string | null;
}

/** Max orphan learners returned by name; the total is always exact. */
export const UNALLOCATED_LEARNERS_LIST_CAP = 25;

/**
 * Learners ENROLLED (STUDENT) on any non-deleted course of THIS org who have NO tutor_allocation row IN THIS
 * org — the orphans no tutor can see (a tutor only sees allocated learners). Enrolment is scoped via
 * course→group.organizationId and the allocation check via tutor_allocation.organizationId, so another
 * org's allocation never hides a learner here. Independent of course-team membership, so an orphan on a
 * course with no team tutor is still listed. Only ACTIVE profiles whose ORG role is learner (roleId 3) count. Returns the exact total plus the first
 * UNALLOCATED_LEARNERS_LIST_CAP learners by name.
 */
export async function listUnallocatedEnrolledLearners(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ total: number; learners: UnallocatedLearnerRow[] }> {
  const scope = and(
    eq(schema.group.organizationId, orgId),
    ne(schema.course.status, 'DELETED'),
    // Real, active learners only: not deactivated, and an ORG learner (an admin/tutor enrolled as a student isn't an orphan).
    eq(schema.profile.status, 'ACTIVE'),
    sql`exists (select 1 from ${schema.organizationmember} where ${schema.organizationmember.profileId} = ${schema.profile.id} and ${schema.organizationmember.organizationId} = ${orgId} and ${schema.organizationmember.roleId} = ${ROLE_STUDENT})`,
    // No tutor link COVERING this enrolled course: unscoped links cover every course; a scoped link only the courses
    // listed in tutor_allocation_course. With no scoped links this is exactly "no allocation row in this org".
    sql`not exists (select 1 from ${schema.tutorAllocation} where ${schema.tutorAllocation.learnerId} = ${schema.profile.id} and ${schema.tutorAllocation.organizationId} = ${orgId} and (${schema.tutorAllocation.scoped} = false or exists (select 1 from ${schema.tutorAllocationCourse} where ${schema.tutorAllocationCourse.allocationId} = ${schema.tutorAllocation.id} and ${schema.tutorAllocationCourse.courseId} = ${schema.course.id})))`
  );
  const [countRows, learners] = await Promise.all([
    client
      .select({ total: sql<number>`cast(count(distinct ${schema.profile.id}) as int)` })
      .from(schema.course)
      .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
      .innerJoin(
        schema.groupmember,
        and(eq(schema.groupmember.groupId, schema.group.id), eq(schema.groupmember.roleId, ROLE_STUDENT))
      )
      .innerJoin(schema.profile, eq(schema.profile.id, schema.groupmember.profileId))
      .where(scope),
    client
      .selectDistinct({ learnerId: schema.profile.id, name: schema.profile.fullname, email: schema.profile.email })
      .from(schema.course)
      .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
      .innerJoin(
        schema.groupmember,
        and(eq(schema.groupmember.groupId, schema.group.id), eq(schema.groupmember.roleId, ROLE_STUDENT))
      )
      .innerJoin(schema.profile, eq(schema.profile.id, schema.groupmember.profileId))
      .where(scope)
      .orderBy(schema.profile.fullname, schema.profile.id)
      .limit(UNALLOCATED_LEARNERS_LIST_CAP)
  ]);
  return { total: Number(countRows[0]?.total ?? 0), learners };
}

/**
 * RECORDED course completions (course_completion rows) per course, counting ONLY learners who are currently enrolled
 * as STUDENTS in that course (groupmember roleId 3) — one grouped query for the whole org. Backs the overview's
 * per-course "completed (recorded)" figure (decision #3). Distinct by learner, so it can never exceed the enrolled
 * count; the caller still caps the percentage at 100.
 */
export async function getRecordedCompletionCountsByCourse(
  orgId: string,
  client: DbOrTxClient = db
): Promise<{ courseId: string; completed: number }[]> {
  const rows = await client
    .select({
      courseId: schema.courseCompletion.courseId,
      completed: sql<number>`cast(count(distinct ${schema.courseCompletion.learnerId}) as int)`
    })
    .from(schema.courseCompletion)
    .innerJoin(schema.course, eq(schema.course.id, schema.courseCompletion.courseId))
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .innerJoin(
      schema.groupmember,
      and(
        eq(schema.groupmember.groupId, schema.course.groupId),
        eq(schema.groupmember.profileId, schema.courseCompletion.learnerId),
        eq(schema.groupmember.roleId, ROLE_STUDENT)
      )
    )
    .where(and(eq(schema.group.organizationId, orgId), ne(schema.course.status, 'DELETED')))
    .groupBy(schema.courseCompletion.courseId);
  return rows.map((r) => ({ courseId: r.courseId, completed: Number(r.completed) }));
}
