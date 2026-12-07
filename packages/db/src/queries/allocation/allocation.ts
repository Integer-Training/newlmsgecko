import * as schema from '@db/schema';

import {
  and,
  asc,
  count,
  db,
  eq,
  exists,
  ilike,
  inArray,
  isNull,
  ne,
  notExists,
  or,
  sql,
  type DbOrTxClient
} from '@db/drizzle';
import { alias } from 'drizzle-orm/pg-core';

// Tutor↔learner allocation (PearlLMS Phase 3). Provider-wide pairs; a tutor is "staff" only for the
// learners allocated to them. `isTutorAllocatedToLearner` backs the real isAllocatedTutor guard.
//
// Per-learner model: the tutor roster (`listLearnersForTutor`) and the isAllocatedTutor guard are ALLOCATION
// ONLY — a tutor sees/reaches just their individually-allocated learners. Course-team membership (a
// course-team TUTOR, groupmember roleId 2, of a course) grants COURSE-level access only (`isCourseTutor`);
// it no longer adds learners to the roster or grants learner-level access.

const ROLE_STUDENT_ID = 3;
const ROLE_TUTOR_ID = 2;
const ROLE_WITHDRAWN_ID = 5;

// Per-course scope (manage-courses). A tutor_allocation link is either UNSCOPED (`scoped = false`, the default and
// every pre-existing row: the tutor covers ALL of the learner's courses) or SCOPED (`scoped = true`: ONLY the courses
// listed in tutor_allocation_course; none listed = no course access, fails closed). With no scoped rows every
// function below behaves exactly as before.

/** A tutor's reach into one learner: every course ('all'), or exactly this set of course ids. */
export type AllocationScope = 'all' | Set<string>;

/** SQL predicate (on tutor_allocation): the link covers this course — unscoped, or the course is listed. */
function linkCoversCourse(courseId: string) {
  return or(
    eq(schema.tutorAllocation.scoped, false),
    exists(
      db
        .select({ one: sql`1` })
        .from(schema.tutorAllocationCourse)
        .where(
          and(
            eq(schema.tutorAllocationCourse.allocationId, schema.tutorAllocation.id),
            eq(schema.tutorAllocationCourse.courseId, courseId)
          )
        )
    )
  )!;
}

/**
 * Is this tutor a course-team TUTOR of a course this learner is enrolled in (as STUDENT)? The course-team
 * side of tutor responsibility (the allocation side is `isTutorAllocatedToLearner`). Derived live from
 * groupmember rows — no allocation row needed. (No PII — ids only.)
 */
export async function isCourseTutorForLearner(tutorId: string, learnerId: string): Promise<boolean> {
  const tut = alias(schema.groupmember, 'tut_member');
  const stu = alias(schema.groupmember, 'stu_member');
  const rows = await db
    .select({ id: tut.id })
    .from(tut)
    .innerJoin(stu, and(eq(stu.groupId, tut.groupId), eq(stu.roleId, ROLE_STUDENT_ID)))
    .where(and(eq(tut.profileId, tutorId), eq(tut.roleId, ROLE_TUTOR_ID), eq(stu.profileId, learnerId)))
    .limit(1);
  return rows.length > 0;
}

/** Is this tutor a course-team TUTOR (roleId 2) of this course? (The course→tutor assignment link.) */
export async function isCourseTutor(tutorId: string, courseId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.groupmember.id })
    .from(schema.groupmember)
    .innerJoin(schema.course, eq(schema.course.groupId, schema.groupmember.groupId))
    .where(
      and(
        eq(schema.course.id, courseId),
        eq(schema.groupmember.profileId, tutorId),
        eq(schema.groupmember.roleId, ROLE_TUTOR_ID)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Does an allocation row pair this tutor with this learner? (No PII — ids only.) With `courseId`, true only when the
 * link also covers that course (unscoped, or the course is in its scope). Without it: ANY link (messaging/identity).
 * `{ unscopedOnly: true }` (Gecko-only): only a WHOLE-learner link counts. Apprenticeship surfaces and `appr.*` alerts
 * use THIS form, never the any-link one: a tutor limited to one regular course (scoped link) is a course tutor, not the
 * apprentice's tutor, and must not see OTJ, reviews, evidence or portfolio (owner decision 8a). This is also the
 * definition of "named tutor" (tutor_allocation, scoped = false).
 */
export async function isTutorAllocatedToLearner(
  tutorId: string,
  learnerId: string,
  courseIdOrOpts?: string | { unscopedOnly: true }
): Promise<boolean> {
  const courseId = typeof courseIdOrOpts === 'string' ? courseIdOrOpts : undefined;
  const unscopedOnly = typeof courseIdOrOpts === 'object' && courseIdOrOpts?.unscopedOnly === true;
  const rows = await db
    .select({ id: schema.tutorAllocation.id })
    .from(schema.tutorAllocation)
    .where(
      and(
        eq(schema.tutorAllocation.tutorId, tutorId),
        eq(schema.tutorAllocation.learnerId, learnerId),
        courseId ? linkCoversCourse(courseId) : undefined,
        unscopedOnly ? eq(schema.tutorAllocation.scoped, false) : undefined
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * What this tutor may reach of this learner: 'all' (unscoped link), a Set of course ids (scoped link — possibly empty,
 * meaning no course access), or null (no link at all). (No PII — ids only.)
 */
export async function getTutorCourseScope(
  tutorId: string,
  learnerId: string,
  client: DbOrTxClient = db
): Promise<AllocationScope | null> {
  const [link] = await client
    .select({ id: schema.tutorAllocation.id, scoped: schema.tutorAllocation.scoped })
    .from(schema.tutorAllocation)
    .where(and(eq(schema.tutorAllocation.tutorId, tutorId), eq(schema.tutorAllocation.learnerId, learnerId)))
    .limit(1);
  if (!link) return null;
  if (!link.scoped) return 'all';
  const rows = await client
    .select({ courseId: schema.tutorAllocationCourse.courseId })
    .from(schema.tutorAllocationCourse)
    .where(eq(schema.tutorAllocationCourse.allocationId, link.id));
  return new Set(rows.map((r) => r.courseId));
}

/**
 * Batched getTutorCourseScope: learnerId -> 'all' | Set<courseId> for ONE tutor, in one query. `learnerIds`
 * omitted = every learner the tutor is linked to; an EMPTY list = an empty map (never an unscoped query). A learner
 * the tutor is not linked to is simply absent.
 */
export async function getTutorScopesForLearners(
  tutorId: string,
  learnerIds?: string[],
  client: DbOrTxClient = db
): Promise<Map<string, AllocationScope>> {
  const out = new Map<string, AllocationScope>();
  if (learnerIds && learnerIds.length === 0) return out;
  const rows = await client
    .select({
      learnerId: schema.tutorAllocation.learnerId,
      scoped: schema.tutorAllocation.scoped,
      courseId: schema.tutorAllocationCourse.courseId
    })
    .from(schema.tutorAllocation)
    .leftJoin(schema.tutorAllocationCourse, eq(schema.tutorAllocationCourse.allocationId, schema.tutorAllocation.id))
    .where(
      and(
        eq(schema.tutorAllocation.tutorId, tutorId),
        learnerIds ? inArray(schema.tutorAllocation.learnerId, learnerIds) : undefined
      )
    );
  for (const r of rows) {
    if (!r.scoped) {
      out.set(r.learnerId, 'all');
      continue;
    }
    const cur = out.get(r.learnerId);
    const set = cur instanceof Set ? cur : new Set<string>();
    if (r.courseId) set.add(r.courseId);
    out.set(r.learnerId, set);
  }
  return out;
}

/**
 * Does this tutor have at least one allocated learner ENROLLED (roleId 3 = STUDENT) in this course — through a link
 * that covers the course (unscoped, or the course is in its scope)? Backs the tutor's read-only course-content
 * access — a tutor may open a course only if they actually mark learners on it. (No PII — ids only.)
 */
export async function isTutorAllocatedToCourse(tutorId: string, courseId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.tutorAllocation.id })
    .from(schema.tutorAllocation)
    .innerJoin(
      schema.groupmember,
      and(eq(schema.groupmember.profileId, schema.tutorAllocation.learnerId), eq(schema.groupmember.roleId, 3))
    )
    .innerJoin(schema.group, eq(schema.group.id, schema.groupmember.groupId))
    .innerJoin(schema.course, eq(schema.course.groupId, schema.group.id))
    .where(and(eq(schema.tutorAllocation.tutorId, tutorId), eq(schema.course.id, courseId), linkCoversCourse(courseId)))
    .limit(1);
  return rows.length > 0;
}

/**
 * The learner ids allocated to this tutor AND enrolled (STUDENT) in this course — the tutor's roster for
 * that course's submissions grid ("Separate groups: <tutor>"). Only links that cover the course count (unscoped, or
 * the course is in the link's scope). Distinct.
 */
export async function listAllocatedLearnerIdsForCourse(tutorId: string, courseId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ learnerId: schema.tutorAllocation.learnerId })
    .from(schema.tutorAllocation)
    .innerJoin(
      schema.groupmember,
      and(eq(schema.groupmember.profileId, schema.tutorAllocation.learnerId), eq(schema.groupmember.roleId, 3))
    )
    .innerJoin(schema.group, eq(schema.group.id, schema.groupmember.groupId))
    .innerJoin(schema.course, eq(schema.course.groupId, schema.group.id))
    .where(
      and(eq(schema.tutorAllocation.tutorId, tutorId), eq(schema.course.id, courseId), linkCoversCourse(courseId))
    );
  return rows.map((r) => r.learnerId);
}

export interface CreateAllocationInput {
  organizationId: string;
  tutorId: string;
  learnerId: string;
  createdBy: string;
}

export async function createAllocation(input: CreateAllocationInput) {
  const [row] = await db.insert(schema.tutorAllocation).values(input).returning();
  return row;
}

export async function getAllocationById(id: string) {
  const [row] = await db.select().from(schema.tutorAllocation).where(eq(schema.tutorAllocation.id, id)).limit(1);
  return row ?? null;
}

export async function deleteAllocationById(id: string) {
  const [row] = await db.delete(schema.tutorAllocation).where(eq(schema.tutorAllocation.id, id)).returning();
  return row ?? null;
}

export interface AllocationWithNames {
  id: string;
  tutorId: string;
  learnerId: string;
  createdAt: string | null;
  tutorName: string | null;
  tutorEmail: string | null;
  learnerName: string | null;
  learnerEmail: string | null;
}

/** All allocations in an org, with tutor + learner display names (for the Manager/Admin UI). */
export async function listAllocationsByOrg(organizationId: string): Promise<AllocationWithNames[]> {
  const tutor = alias(schema.profile, 'tutor_profile');
  const learner = alias(schema.profile, 'learner_profile');
  return db
    .select({
      id: schema.tutorAllocation.id,
      tutorId: schema.tutorAllocation.tutorId,
      learnerId: schema.tutorAllocation.learnerId,
      createdAt: schema.tutorAllocation.createdAt,
      tutorName: tutor.fullname,
      tutorEmail: tutor.email,
      learnerName: learner.fullname,
      learnerEmail: learner.email
    })
    .from(schema.tutorAllocation)
    .leftJoin(tutor, eq(tutor.id, schema.tutorAllocation.tutorId))
    .leftJoin(learner, eq(learner.id, schema.tutorAllocation.learnerId))
    .where(eq(schema.tutorAllocation.organizationId, organizationId))
    .orderBy(schema.tutorAllocation.createdAt);
}

export interface ListAllocationsPageOptions {
  page?: number;
  limit?: number;
  tutorId?: string;
  learnerId?: string;
  /** Case-insensitive match on either side's name/email. */
  search?: string;
}

/**
 * One page of the org's allocations (the Manager/Admin table), filterable by tutor / learner / free-text
 * search. Stable order (`created_at, id`) so pages never skip or repeat a row. `listAllocationsByOrg` stays
 * the unpaginated read for the management aggregates (tutor learner-counts need every pair).
 */
export async function listAllocationsPageByOrg(organizationId: string, options: ListAllocationsPageOptions = {}) {
  const page = options.page && options.page > 0 ? options.page : 1;
  const limit = options.limit && options.limit > 0 ? Math.min(options.limit, 100) : 50;
  const offset = (page - 1) * limit;
  const search = options.search?.trim();

  const tutor = alias(schema.profile, 'tutor_profile');
  const learner = alias(schema.profile, 'learner_profile');

  const conditions = [eq(schema.tutorAllocation.organizationId, organizationId)];
  if (options.tutorId) conditions.push(eq(schema.tutorAllocation.tutorId, options.tutorId));
  if (options.learnerId) conditions.push(eq(schema.tutorAllocation.learnerId, options.learnerId));
  if (search) {
    const value = `%${search}%`;
    conditions.push(
      or(
        ilike(tutor.fullname, value),
        ilike(tutor.email, value),
        ilike(learner.fullname, value),
        ilike(learner.email, value)
      )!
    );
  }
  const where = and(...conditions);

  const [totalRow] = await db
    .select({ count: count() })
    .from(schema.tutorAllocation)
    .leftJoin(tutor, eq(tutor.id, schema.tutorAllocation.tutorId))
    .leftJoin(learner, eq(learner.id, schema.tutorAllocation.learnerId))
    .where(where);
  const total = Number(totalRow?.count ?? 0);

  const items: AllocationWithNames[] = await db
    .select({
      id: schema.tutorAllocation.id,
      tutorId: schema.tutorAllocation.tutorId,
      learnerId: schema.tutorAllocation.learnerId,
      createdAt: schema.tutorAllocation.createdAt,
      tutorName: tutor.fullname,
      tutorEmail: tutor.email,
      learnerName: learner.fullname,
      learnerEmail: learner.email
    })
    .from(schema.tutorAllocation)
    .leftJoin(tutor, eq(tutor.id, schema.tutorAllocation.tutorId))
    .leftJoin(learner, eq(learner.id, schema.tutorAllocation.learnerId))
    .where(where)
    .orderBy(asc(schema.tutorAllocation.createdAt), asc(schema.tutorAllocation.id))
    .limit(limit)
    .offset(offset);

  return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

export interface AssignablePersonRow {
  userId: string;
  name: string;
  email: string;
}

export interface SearchAssignablePeopleOptions {
  /** 2 (TUTOR) or 3 (STUDENT) — the org-scoped role of the people being searched. */
  role: number;
  search?: string;
  limit?: number;
  /**
   * When searching learners: hide learners already allocated to this tutor. When searching tutors: hide
   * tutors already allocated to this learner. (The DB UNIQUE would 409 on them anyway.)
   */
  excludePairedWith?: string;
}

/**
 * ACTIVE org members of one role, matched by name/email, for the allocation typeahead pickers. Capped
 * (default 20, max 50) — never a roster dump. Deactivated users and members with no profile row are
 * excluded. Authorization is unchanged: `createTutorAllocation` still re-validates both roles server-side.
 */
export async function searchAssignablePeople(
  organizationId: string,
  options: SearchAssignablePeopleOptions
): Promise<AssignablePersonRow[]> {
  const limit = options.limit && options.limit > 0 ? Math.min(options.limit, 50) : 20;
  const search = options.search?.trim();

  const conditions = [
    eq(schema.organizationmember.organizationId, organizationId),
    eq(schema.organizationmember.roleId, options.role),
    eq(schema.profile.status, 'ACTIVE')
  ];
  if (search) {
    const value = `%${search}%`;
    conditions.push(or(ilike(schema.profile.fullname, value), ilike(schema.profile.email, value))!);
  }
  if (options.excludePairedWith) {
    const searchingLearners = options.role === ROLE_STUDENT_ID;
    const pairedCol = searchingLearners ? schema.tutorAllocation.tutorId : schema.tutorAllocation.learnerId;
    const selfCol = searchingLearners ? schema.tutorAllocation.learnerId : schema.tutorAllocation.tutorId;
    conditions.push(
      notExists(
        db
          .select({ one: sql`1` })
          .from(schema.tutorAllocation)
          .where(and(eq(pairedCol, options.excludePairedWith), eq(selfCol, schema.profile.id)))
      )
    );
  }

  const rows = await db
    .select({
      userId: schema.profile.id,
      fullname: schema.profile.fullname,
      profileEmail: schema.profile.email,
      memberEmail: schema.organizationmember.email
    })
    .from(schema.organizationmember)
    .innerJoin(schema.profile, eq(schema.organizationmember.profileId, schema.profile.id))
    .where(and(...conditions))
    .orderBy(asc(schema.profile.fullname), asc(schema.profile.id))
    .limit(limit);

  return rows.map((row) => {
    const email = (row.profileEmail || row.memberEmail || '').trim();
    const name = row.fullname?.trim() || (email.includes('@') ? email.split('@')[0] : email) || '';
    return { userId: row.userId, name, email };
  });
}

export interface AllocatedLearner {
  learnerId: string;
  name: string | null;
  email: string | null;
}

/** Distinct-merge two learner rosters by learnerId, keeping the first name/email seen, ordered by name. */
function mergeLearners(...lists: AllocatedLearner[][]): AllocatedLearner[] {
  const byId = new Map<string, AllocatedLearner>();
  for (const list of lists) for (const l of list) if (!byId.has(l.learnerId)) byId.set(l.learnerId, l);
  return [...byId.values()].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
}

/**
 * The learners ONE tutor is responsible for — the caseload's roster (PearlLMS Phase 3 Step 4). ALLOCATION
 * ONLY (per-learner model): just the learners individually allocated to them (`tutor_allocation`). Course-team
 * membership does NOT add learners here. Distinct by learner, ordered by name. Mirrors the isAllocatedTutor
 * guard so the caseload never lists a learner the tutor can't reach.
 */
export async function listLearnersForTutor(tutorId: string): Promise<AllocatedLearner[]> {
  const allocated = (await db
    .selectDistinct({
      learnerId: schema.tutorAllocation.learnerId,
      // Real name from user.name (profile.fullname is a username-style handle for most accounts) — fallback only.
      name: sql<string | null>`coalesce(nullif(btrim(${schema.user.name}), ''), ${schema.profile.fullname})`,
      email: schema.profile.email
    })
    .from(schema.tutorAllocation)
    .leftJoin(schema.profile, eq(schema.profile.id, schema.tutorAllocation.learnerId))
    .leftJoin(schema.user, eq(schema.user.id, schema.tutorAllocation.learnerId))
    .where(eq(schema.tutorAllocation.tutorId, tutorId))) as AllocatedLearner[];
  return mergeLearners(allocated);
}

/**
 * ONE query for many tutors' rosters: tutorId -> distinct allocated learner ids (tutor_allocation ONLY, exactly the
 * learner set listLearnersForTutor(tutorId) returns, with no org filter — same as that function). Backs the admin
 * overview's per-tutor stats, which used to call listLearnersForTutor once per tutor. An empty tutor list is an empty
 * map (never an unscoped query); a tutor with no allocations is simply absent.
 */
export async function listAllocatedLearnerIdsByTutors(tutorIds: string[]): Promise<Map<string, string[]>> {
  const byTutor = new Map<string, string[]>();
  if (tutorIds.length === 0) return byTutor;
  const rows = await db
    .selectDistinct({ tutorId: schema.tutorAllocation.tutorId, learnerId: schema.tutorAllocation.learnerId })
    .from(schema.tutorAllocation)
    .where(inArray(schema.tutorAllocation.tutorId, tutorIds));
  for (const r of rows) {
    const list = byTutor.get(r.tutorId);
    if (list) list.push(r.learnerId);
    else byTutor.set(r.tutorId, [r.learnerId]);
  }
  return byTutor;
}

export interface AllocatedTutor {
  tutorId: string;
  email: string | null;
}

/**
 * The tutors allocated to ONE learner, distinct, with email (PearlLMS Phase 3 Step 6). Backs the
 * "submission created → the learner's allocated tutor(s)" notification. Sourced from `tutor_allocation`;
 * an empty result means the learner has no allocated tutor yet (caller sends nothing). With `courseId`, only the
 * tutors whose link covers that course (unscoped, or the course is in the link's scope).
 */
export async function listTutorsForLearner(
  learnerId: string,
  courseId?: string,
  opts: { unscopedOnly?: boolean } = {}
): Promise<AllocatedTutor[]> {
  // Ordered by allocation age (then id) so "the learner's tutor" / tutors[0] is deterministic. (UNIQUE
  // (tutor_id, learner_id) already makes the rows distinct; DISTINCT can't ORDER BY a non-selected column.)
  return db
    .select({ tutorId: schema.tutorAllocation.tutorId, email: schema.profile.email })
    .from(schema.tutorAllocation)
    .leftJoin(schema.profile, eq(schema.profile.id, schema.tutorAllocation.tutorId))
    .where(
      and(
        eq(schema.tutorAllocation.learnerId, learnerId),
        courseId ? linkCoversCourse(courseId) : undefined,
        opts.unscopedOnly ? eq(schema.tutorAllocation.scoped, false) : undefined
      )
    )
    .orderBy(asc(schema.tutorAllocation.createdAt), asc(schema.tutorAllocation.id));
}

/**
 * As listTutorsForLearner, but only allocations of ONE organization (used where the record's org is known). Gecko-only
 * export: default = ANY link (unchanged meaning). `unscopedOnly` = only whole-learner links (the apprenticeship NAMED
 * tutors: apprenticeship alerts never go to a tutor scoped to one regular course). `courseId` = only links covering it.
 * Ordered by allocation age then id (rows are already distinct: UNIQUE (tutor_id, learner_id)).
 */
export async function listTutorsForLearnerInOrg(
  learnerId: string,
  organizationId: string,
  opts: { courseId?: string; unscopedOnly?: boolean } = {}
): Promise<AllocatedTutor[]> {
  return db
    .select({ tutorId: schema.tutorAllocation.tutorId, email: schema.profile.email })
    .from(schema.tutorAllocation)
    .leftJoin(schema.profile, eq(schema.profile.id, schema.tutorAllocation.tutorId))
    .where(
      and(
        eq(schema.tutorAllocation.learnerId, learnerId),
        eq(schema.tutorAllocation.organizationId, organizationId),
        opts.courseId ? linkCoversCourse(opts.courseId) : undefined,
        opts.unscopedOnly ? eq(schema.tutorAllocation.scoped, false) : undefined
      )
    )
    .orderBy(asc(schema.tutorAllocation.createdAt), asc(schema.tutorAllocation.id));
}

/** Distinct STUDENT learners in this org's courses that have at least one course-team TUTOR assigned. */
async function listCourseTeamLearnersForOrg(organizationId: string): Promise<AllocatedLearner[]> {
  const tut = alias(schema.groupmember, 'tut_member');
  const stu = alias(schema.groupmember, 'stu_member');
  return db
    .selectDistinct({ learnerId: stu.profileId, name: schema.profile.fullname, email: schema.profile.email })
    .from(schema.group)
    .innerJoin(tut, and(eq(tut.groupId, schema.group.id), eq(tut.roleId, ROLE_TUTOR_ID)))
    .innerJoin(stu, and(eq(stu.groupId, schema.group.id), eq(stu.roleId, ROLE_STUDENT_ID)))
    .innerJoin(schema.profile, eq(schema.profile.id, stu.profileId))
    .where(eq(schema.group.organizationId, organizationId)) as Promise<AllocatedLearner[]>;
}

/**
 * Every supervised learner in an org, distinct (for the Admin oversight caseload). The UNION of allocated
 * learners AND learners in a course that has a course-team TUTOR — so the Admin oversight caseload matches
 * the union of the tutors' (now course-extended) caseloads.
 */
export async function listAllocatedLearnersForOrg(organizationId: string): Promise<AllocatedLearner[]> {
  const [allocated, courseTeam] = await Promise.all([
    db
      .selectDistinct({
        learnerId: schema.tutorAllocation.learnerId,
        name: schema.profile.fullname,
        email: schema.profile.email
      })
      .from(schema.tutorAllocation)
      .leftJoin(schema.profile, eq(schema.profile.id, schema.tutorAllocation.learnerId))
      .where(eq(schema.tutorAllocation.organizationId, organizationId)) as Promise<AllocatedLearner[]>,
    listCourseTeamLearnersForOrg(organizationId)
  ]);
  return mergeLearners(allocated, courseTeam);
}

/** A profile's role id in an org (for validating tutor=TUTOR, learner=STUDENT before allocating). */
export async function getOrgMemberRoleId(organizationId: string, profileId: string): Promise<number | null> {
  const rows = await db
    .select({ roleId: schema.organizationmember.roleId })
    .from(schema.organizationmember)
    .where(
      and(
        eq(schema.organizationmember.organizationId, organizationId),
        eq(schema.organizationmember.profileId, profileId)
      )
    )
    .limit(1);
  return rows[0]?.roleId ?? null;
}

/** A profile's org role id AND account status (ACTIVE | DEACTIVATED) — for "is B an ACTIVE tutor" checks. */
export async function getOrgMemberRoleAndStatus(
  organizationId: string,
  profileId: string
): Promise<{ roleId: number | null; status: string | null } | null> {
  const rows = await db
    .select({ roleId: schema.organizationmember.roleId, status: schema.profile.status })
    .from(schema.organizationmember)
    .leftJoin(schema.profile, eq(schema.profile.id, schema.organizationmember.profileId))
    .where(
      and(
        eq(schema.organizationmember.organizationId, organizationId),
        eq(schema.organizationmember.profileId, profileId)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export interface MoveAllocationsInput {
  organizationId: string;
  fromTutorId: string;
  toTutorId: string;
  /** Specific learners, or 'all' = every learner currently allocated to the from-tutor (resolved in the tx). */
  learnerIds: string[] | 'all';
  createdBy: string;
}

export interface MoveAllocationsResult {
  /** Learners taken off the from-tutor AND newly allocated to the to-tutor (allocationId = the new row). */
  moved: { learnerId: string; allocationId: string }[];
  /** Learners taken off the from-tutor who were ALREADY with the to-tutor (co-tutor) — nothing was added. */
  alreadyWithTarget: string[];
}

/**
 * Atomically hand learners from one tutor to another (switch / bulk move). Must run inside a transaction
 * (`runInTransaction`): 1) lock + read the from-tutor's links WITH their course scope, then DELETE them (the row
 * lock settles races, a loser gets 0 rows); 2) INSERT the to-tutor's links carrying the same scope, ON CONFLICT DO
 * NOTHING; 3) a learner already linked to the to-tutor (co-tutor) is reported as `alreadyWithTarget` and the scopes are
 * MERGED (an unscoped side wins; two scoped sides union, then canonicalise); 4) archive the from-tutor↔learner
 * message threads. Learners that were not allocated to the from-tutor appear in neither list. There is never a moment
 * a learner is unallocated. With no scoped links this is exactly the previous behaviour.
 */
export async function moveAllocationsTx(tx: DbOrTxClient, input: MoveAllocationsInput): Promise<MoveAllocationsResult> {
  const { organizationId, fromTutorId, toTutorId, learnerIds, createdBy } = input;
  if (learnerIds !== 'all' && learnerIds.length === 0) return { moved: [], alreadyWithTarget: [] };

  // Serialise with manage-courses saves: lock every affected learner (sorted, so concurrent moves cannot deadlock)
  // BEFORE locking their links.
  const affected = await tx
    .select({ learnerId: schema.tutorAllocation.learnerId })
    .from(schema.tutorAllocation)
    .where(
      and(
        eq(schema.tutorAllocation.organizationId, organizationId),
        eq(schema.tutorAllocation.tutorId, fromTutorId),
        learnerIds === 'all' ? sql`true` : inArray(schema.tutorAllocation.learnerId, learnerIds)
      )
    );
  for (const id of [...new Set(affected.map((a) => a.learnerId))].sort()) await lockLearnerForUpdateTx(tx, id);

  // Lock the from-tutor's links and read their scope BEFORE deleting (the delete cascades the scope rows away).
  const links = await tx
    .select({
      id: schema.tutorAllocation.id,
      learnerId: schema.tutorAllocation.learnerId,
      scoped: schema.tutorAllocation.scoped
    })
    .from(schema.tutorAllocation)
    .where(
      and(
        eq(schema.tutorAllocation.organizationId, organizationId),
        eq(schema.tutorAllocation.tutorId, fromTutorId),
        learnerIds === 'all' ? sql`true` : inArray(schema.tutorAllocation.learnerId, learnerIds)
      )
    )
    .for('update');
  if (links.length === 0) return { moved: [], alreadyWithTarget: [] };

  const scopeByAllocation = await listAllocationScopeCourseIds(
    links.filter((l) => l.scoped).map((l) => l.id),
    tx
  );
  const sourceByLearner = new Map(
    links.map((l) => [l.learnerId, { scoped: l.scoped, courseIds: scopeByAllocation.get(l.id) ?? [] }] as const)
  );

  const deleted = await tx
    .delete(schema.tutorAllocation)
    .where(
      inArray(
        schema.tutorAllocation.id,
        links.map((l) => l.id)
      )
    )
    .returning({ learnerId: schema.tutorAllocation.learnerId });
  const removedIds = deleted.map((r) => r.learnerId);
  if (removedIds.length === 0) return { moved: [], alreadyWithTarget: [] };

  const inserted = await tx
    .insert(schema.tutorAllocation)
    .values(
      removedIds.map((learnerId) => ({
        organizationId,
        tutorId: toTutorId,
        learnerId,
        createdBy,
        scoped: sourceByLearner.get(learnerId)?.scoped ?? false
      }))
    )
    .onConflictDoNothing({ target: [schema.tutorAllocation.tutorId, schema.tutorAllocation.learnerId] })
    .returning({ id: schema.tutorAllocation.id, learnerId: schema.tutorAllocation.learnerId });
  const newByLearner = new Map(inserted.map((r) => [r.learnerId, r.id] as const));

  // Carry the course scope onto the freshly created links.
  const newScopeRows = inserted.flatMap((r) => {
    const src = sourceByLearner.get(r.learnerId);
    return src?.scoped ? src.courseIds.map((courseId) => ({ allocationId: r.id, courseId })) : [];
  });
  if (newScopeRows.length > 0) {
    await tx.insert(schema.tutorAllocationCourse).values(newScopeRows).onConflictDoNothing();
  }

  // Learners the to-tutor ALREADY had (co-tutor): merge the scopes into their existing link.
  const mergeLearnerIds = removedIds.filter((id) => !newByLearner.has(id));
  if (mergeLearnerIds.length > 0) {
    const existing = await tx
      .select({
        id: schema.tutorAllocation.id,
        learnerId: schema.tutorAllocation.learnerId,
        scoped: schema.tutorAllocation.scoped
      })
      .from(schema.tutorAllocation)
      .where(
        and(eq(schema.tutorAllocation.tutorId, toTutorId), inArray(schema.tutorAllocation.learnerId, mergeLearnerIds))
      );
    for (const target of existing) {
      const src = sourceByLearner.get(target.learnerId);
      if (!src || !target.scoped) continue; // target already covers everything
      if (!src.scoped) {
        await setAllocationScopedTx(tx, target.id, false); // all + something = all
      } else {
        await addAllocationScopeCoursesTx(tx, target.id, src.courseIds);
        await canonicaliseAllocationScopeTx(tx, target.id);
      }
    }
  }

  // The old tutor↔learner threads become read-only history (same effect as removeTutorAllocation).
  await tx
    .update(schema.messageThread)
    .set({ archivedAt: sql`now()` })
    .where(
      and(
        eq(schema.messageThread.tutorId, fromTutorId),
        inArray(schema.messageThread.learnerId, removedIds),
        isNull(schema.messageThread.archivedAt)
      )
    );

  return {
    moved: removedIds
      .filter((id) => newByLearner.has(id))
      .map((id) => ({ learnerId: id, allocationId: newByLearner.get(id)! })),
    alreadyWithTarget: removedIds.filter((id) => !newByLearner.has(id))
  };
}

// ── Per-course scope: read helpers ───────────────────────────────────────────────────────────────────────────────

/** allocationId -> the course ids in its scope (only scoped links have rows). An empty id list is an empty map. */
export async function listAllocationScopeCourseIds(
  allocationIds: string[],
  client: DbOrTxClient = db
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (allocationIds.length === 0) return out;
  const rows = await client
    .select({
      allocationId: schema.tutorAllocationCourse.allocationId,
      courseId: schema.tutorAllocationCourse.courseId
    })
    .from(schema.tutorAllocationCourse)
    .where(inArray(schema.tutorAllocationCourse.allocationId, allocationIds));
  for (const r of rows) {
    const list = out.get(r.allocationId);
    if (list) list.push(r.courseId);
    else out.set(r.allocationId, [r.courseId]);
  }
  return out;
}

/** A learner's tutor link with its course scope and the tutor's display fields (for admin / learner-facing labels). */
export interface LearnerTutorLink {
  allocationId: string;
  learnerId: string;
  tutorId: string;
  /** Real name (user.name) falling back to the profile handle. */
  tutorName: string | null;
  tutorEmail: string | null;
  /** ACTIVE | DEACTIVATED. */
  tutorStatus: string | null;
  /** false = covers all the learner's courses; true = only `courseIds`. */
  scoped: boolean;
  /** Empty when `scoped` is false. */
  courseIds: string[];
  createdAt: string;
}

/**
 * Every tutor link of the given learners, with scope + tutor display fields, in ONE batched read (oldest link
 * first, so `[0]` is "the learner's tutor"). An empty learner list is an empty array (never an unscoped query).
 */
export async function listTutorLinksForLearners(
  learnerIds: string[],
  client: DbOrTxClient = db
): Promise<LearnerTutorLink[]> {
  if (learnerIds.length === 0) return [];
  const rows = await client
    .select({
      allocationId: schema.tutorAllocation.id,
      learnerId: schema.tutorAllocation.learnerId,
      tutorId: schema.tutorAllocation.tutorId,
      tutorName: sql<string | null>`coalesce(nullif(btrim(${schema.user.name}), ''), ${schema.profile.fullname})`,
      tutorEmail: schema.profile.email,
      tutorStatus: schema.profile.status,
      scoped: schema.tutorAllocation.scoped,
      createdAt: schema.tutorAllocation.createdAt
    })
    .from(schema.tutorAllocation)
    .leftJoin(schema.profile, eq(schema.profile.id, schema.tutorAllocation.tutorId))
    .leftJoin(schema.user, eq(schema.user.id, schema.tutorAllocation.tutorId))
    .where(inArray(schema.tutorAllocation.learnerId, learnerIds))
    .orderBy(asc(schema.tutorAllocation.createdAt), asc(schema.tutorAllocation.id));
  const scopes = await listAllocationScopeCourseIds(
    rows.filter((r) => r.scoped).map((r) => r.allocationId),
    client
  );
  return rows.map((r) => ({ ...r, courseIds: r.scoped ? (scopes.get(r.allocationId) ?? []) : [] }));
}

async function listLearnerCourseIdsByRoles(
  learnerId: string,
  organizationId: string,
  roleIds: number[],
  client: DbOrTxClient
): Promise<string[]> {
  const rows = await client
    .selectDistinct({ courseId: schema.course.id })
    .from(schema.groupmember)
    .innerJoin(schema.course, eq(schema.course.groupId, schema.groupmember.groupId))
    .innerJoin(schema.group, eq(schema.group.id, schema.groupmember.groupId))
    .where(
      and(
        eq(schema.groupmember.profileId, learnerId),
        inArray(schema.groupmember.roleId, roleIds),
        eq(schema.group.organizationId, organizationId),
        ne(schema.course.status, 'DELETED')
      )
    );
  return rows.map((r) => r.courseId);
}

/** The course ids a learner is currently ENROLLED in, in this org (role STUDENT; withdrawn and deleted courses excluded). */
export function listEnrolledCourseIds(
  learnerId: string,
  organizationId: string,
  client: DbOrTxClient = db
): Promise<string[]> {
  return listLearnerCourseIdsByRoles(learnerId, organizationId, [ROLE_STUDENT_ID], client);
}

/**
 * EVERY course the learner has ever been a member of in this org: enrolled (STUDENT) AND withdrawn (WITHDRAWN);
 * deleted courses excluded. The basis for "does this scope cover everything" — a withdrawn course can come back on
 * re-enrolment, so it must not be treated as absent.
 */
export function listMemberCourseIds(
  learnerId: string,
  organizationId: string,
  client: DbOrTxClient = db
): Promise<string[]> {
  return listLearnerCourseIdsByRoles(learnerId, organizationId, [ROLE_STUDENT_ID, ROLE_WITHDRAWN_ID], client);
}

// ── Per-course scope: write helpers (call inside a transaction) ──────────────────────────────────────────────────

/** Flip a link's scoped flag. Turning scoping OFF also drops its (now meaningless) course rows. */
export async function setAllocationScopedTx(tx: DbOrTxClient, allocationId: string, scoped: boolean): Promise<void> {
  await tx.update(schema.tutorAllocation).set({ scoped }).where(eq(schema.tutorAllocation.id, allocationId));
  if (!scoped) {
    await tx.delete(schema.tutorAllocationCourse).where(eq(schema.tutorAllocationCourse.allocationId, allocationId));
  }
}

/** Add courses to a link's scope (idempotent). Does not change the scoped flag. */
export async function addAllocationScopeCoursesTx(
  tx: DbOrTxClient,
  allocationId: string,
  courseIds: string[]
): Promise<void> {
  if (courseIds.length === 0) return;
  await tx
    .insert(schema.tutorAllocationCourse)
    .values(courseIds.map((courseId) => ({ allocationId, courseId })))
    .onConflictDoNothing();
}

/**
 * Replace a link's scope with exactly these courses and mark it scoped. (An empty list = a scoped link with no
 * courses = no course access; callers normally delete the link instead.)
 */
export async function replaceAllocationScopeTx(
  tx: DbOrTxClient,
  allocationId: string,
  courseIds: string[]
): Promise<void> {
  await tx.delete(schema.tutorAllocationCourse).where(eq(schema.tutorAllocationCourse.allocationId, allocationId));
  await addAllocationScopeCoursesTx(tx, allocationId, courseIds);
  await tx.update(schema.tutorAllocation).set({ scoped: true }).where(eq(schema.tutorAllocation.id, allocationId));
}

/** Delete a link by id inside a transaction (scope rows cascade). Returns the deleted row or null. */
export async function deleteAllocationByIdTx(tx: DbOrTxClient, id: string) {
  const [row] = await tx.delete(schema.tutorAllocation).where(eq(schema.tutorAllocation.id, id)).returning();
  return row ?? null;
}

/**
 * Canonical form: a SCOPED link whose scope covers EVERY course the learner has ever been a member of in the link's
 * org (enrolled OR withdrawn) is stored UNSCOPED. Withdrawn courses count: a tutor scoped to {A} must not widen to
 * "all" just because B was withdrawn, or they would silently gain B on re-enrolment. A scoped link with an empty
 * scope, or a learner with no memberships, is left alone. Returns true when it changed.
 */
export async function canonicaliseAllocationScopeTx(tx: DbOrTxClient, allocationId: string): Promise<boolean> {
  const [link] = await tx
    .select({
      learnerId: schema.tutorAllocation.learnerId,
      organizationId: schema.tutorAllocation.organizationId,
      scoped: schema.tutorAllocation.scoped
    })
    .from(schema.tutorAllocation)
    .where(eq(schema.tutorAllocation.id, allocationId))
    .limit(1);
  if (!link || !link.scoped) return false;
  const [members, scope] = await Promise.all([
    listMemberCourseIds(link.learnerId, link.organizationId, tx),
    listAllocationScopeCourseIds([allocationId], tx)
  ]);
  const inScope = new Set(scope.get(allocationId) ?? []);
  if (inScope.size === 0 || members.length === 0 || !members.every((id) => inScope.has(id))) return false;
  await setAllocationScopedTx(tx, allocationId, false);
  return true;
}

export interface SetTutorScopeInput {
  organizationId: string;
  learnerId: string;
  tutorId: string;
  /** 'all' = unscoped link; an array = scoped to exactly these courses. */
  scope: 'all' | string[];
  createdBy: string;
}

/**
 * Make sure this tutor↔learner link exists with exactly this scope (creates it if missing). Returns the link id and
 * whether it was newly created / whether its scope changed. Idempotent — a repeat call with the same scope is a no-op.
 * Does NOT touch other tutors' links (see excludeCourseFromOtherLinksTx).
 */
export async function setTutorScopeForLearnerTx(
  tx: DbOrTxClient,
  input: SetTutorScopeInput
): Promise<{ allocationId: string; created: boolean; changed: boolean }> {
  const { organizationId, learnerId, tutorId, scope, createdBy } = input;
  const wantScoped = scope !== 'all';
  const [existing] = await tx
    .select({ id: schema.tutorAllocation.id, scoped: schema.tutorAllocation.scoped })
    .from(schema.tutorAllocation)
    .where(and(eq(schema.tutorAllocation.tutorId, tutorId), eq(schema.tutorAllocation.learnerId, learnerId)))
    .for('update')
    .limit(1);

  if (!existing) {
    const [row] = await tx
      .insert(schema.tutorAllocation)
      .values({ organizationId, tutorId, learnerId, createdBy, scoped: wantScoped })
      .onConflictDoNothing({ target: [schema.tutorAllocation.tutorId, schema.tutorAllocation.learnerId] })
      .returning({ id: schema.tutorAllocation.id });
    if (row) {
      if (wantScoped) await addAllocationScopeCoursesTx(tx, row.id, scope as string[]);
      return { allocationId: row.id, created: true, changed: true };
    }
    // Lost a creation race — fall through to the update path against the winner's row.
    const [raced] = await tx
      .select({ id: schema.tutorAllocation.id, scoped: schema.tutorAllocation.scoped })
      .from(schema.tutorAllocation)
      .where(and(eq(schema.tutorAllocation.tutorId, tutorId), eq(schema.tutorAllocation.learnerId, learnerId)))
      .limit(1);
    if (!raced) throw new Error('Allocation link vanished during creation');
    return applyScopeToExisting(tx, raced, scope);
  }
  return applyScopeToExisting(tx, existing, scope);
}

async function applyScopeToExisting(
  tx: DbOrTxClient,
  link: { id: string; scoped: boolean },
  scope: 'all' | string[]
): Promise<{ allocationId: string; created: boolean; changed: boolean }> {
  if (scope === 'all') {
    if (!link.scoped) return { allocationId: link.id, created: false, changed: false };
    await setAllocationScopedTx(tx, link.id, false);
    return { allocationId: link.id, created: false, changed: true };
  }
  const current = link.scoped ? ((await listAllocationScopeCourseIds([link.id], tx)).get(link.id) ?? []) : null;
  const want = new Set(scope);
  if (current && current.length === want.size && current.every((id) => want.has(id))) {
    return { allocationId: link.id, created: false, changed: false };
  }
  await replaceAllocationScopeTx(tx, link.id, scope);
  return { allocationId: link.id, created: false, changed: true };
}

/**
 * The tutors Manage courses must NEVER narrow, scope or delete for this learner: the apprentice's NAMED tutors. In
 * Gecko the named tutor of an apprenticeship is the learner's tutor_allocation pair (owner decision 6a), so a link is
 * protected when it is UNSCOPED (whole-learner) and the learner has an ACTIVE apprenticeship enrolment
 * (appr_enrolment.withdrawn_at is null) in this org. A scoped link is a course tutor, not a named tutor (decision 8a).
 * This only READS apprenticeship state; course withdrawal and apprenticeship withdrawal stay independent (9a).
 */
export async function listProtectedNamedTutorIds(
  learnerId: string,
  organizationId: string,
  client: DbOrTxClient = db
): Promise<string[]> {
  const rows = await client
    .selectDistinct({ tutorId: schema.tutorAllocation.tutorId })
    .from(schema.tutorAllocation)
    .where(
      and(
        eq(schema.tutorAllocation.learnerId, learnerId),
        eq(schema.tutorAllocation.organizationId, organizationId),
        eq(schema.tutorAllocation.scoped, false),
        exists(
          client
            .select({ one: sql`1` })
            .from(schema.apprEnrolment)
            .where(
              and(
                eq(schema.apprEnrolment.learnerId, learnerId),
                eq(schema.apprEnrolment.organizationId, organizationId),
                isNull(schema.apprEnrolment.withdrawnAt)
              )
            )
        )
      )
    );
  return rows.map((r) => r.tutorId);
}

export interface ExcludedLink {
  allocationId: string;
  tutorId: string;
  /** The link no longer covers any ENROLLED course — the caller should delete it (and archive the thread). */
  becameEmpty: boolean;
}

/**
 * Take one course out of the OTHER tutors' links for a learner (everyone except `exceptTutorId`; omit it to affect
 * every tutor, e.g. when the course itself is withdrawn). Per affected link:
 *  - SCOPED and listing the course: the course row is deleted;
 *  - UNSCOPED: only when `narrowUnscoped` — it becomes scoped to `enrolledCourseIds` minus this course (use when
 *    the course is being handed to a different tutor; leave false when the course is being withdrawn). Pass
 *    `listMemberCourseIds` (enrolled + withdrawn) here so the narrowed tutor keeps their reach over withdrawn
 *    courses, which would otherwise be dropped from their scope.
 * Links are never deleted here — `becameEmpty` tells the caller which ones to remove (so it can archive threads).
 * `becameEmpty` = the link's remaining scope covers none of `activeCourseIds` (the learner's ENROLLED courses, e.g.
 * `listEnrolledCourseIds`; this course is ignored even if still enrolled). Defaults to `enrolledCourseIds`.
 */
export async function excludeCourseFromOtherLinksTx(
  tx: DbOrTxClient,
  input: {
    learnerId: string;
    courseId: string;
    exceptTutorId?: string;
    enrolledCourseIds: string[];
    /** Enrolled (role STUDENT) course ids only — decides `becameEmpty`. Defaults to `enrolledCourseIds`. */
    activeCourseIds?: string[];
    narrowUnscoped: boolean;
    /** Tutors whose link is never touched (the apprentice's named tutors — listProtectedNamedTutorIds). */
    protectedTutorIds?: ReadonlySet<string>;
  }
): Promise<ExcludedLink[]> {
  const { learnerId, courseId, exceptTutorId, enrolledCourseIds, narrowUnscoped, protectedTutorIds } = input;
  const active = new Set((input.activeCourseIds ?? enrolledCourseIds).filter((id) => id !== courseId));
  const coversActive = (ids: string[]) => ids.some((id) => id !== courseId && active.has(id));
  const links = await tx
    .select({
      id: schema.tutorAllocation.id,
      tutorId: schema.tutorAllocation.tutorId,
      scoped: schema.tutorAllocation.scoped
    })
    .from(schema.tutorAllocation)
    .where(
      and(
        eq(schema.tutorAllocation.learnerId, learnerId),
        exceptTutorId ? ne(schema.tutorAllocation.tutorId, exceptTutorId) : undefined
      )
    )
    .for('update');
  const scopes = await listAllocationScopeCourseIds(
    links.filter((l) => l.scoped).map((l) => l.id),
    tx
  );

  const affected: ExcludedLink[] = [];
  for (const link of links) {
    // Decision 6a: a named (apprenticeship) tutor's link is never narrowed, scoped or deleted by Manage courses.
    if (protectedTutorIds?.has(link.tutorId)) continue;
    if (!link.scoped) {
      if (!narrowUnscoped) continue;
      const rest = enrolledCourseIds.filter((id) => id !== courseId);
      await replaceAllocationScopeTx(tx, link.id, rest);
      affected.push({ allocationId: link.id, tutorId: link.tutorId, becameEmpty: !coversActive(rest) });
      continue;
    }
    const current = scopes.get(link.id) ?? [];
    if (!current.includes(courseId)) continue;
    await tx
      .delete(schema.tutorAllocationCourse)
      .where(
        and(eq(schema.tutorAllocationCourse.allocationId, link.id), eq(schema.tutorAllocationCourse.courseId, courseId))
      );
    affected.push({ allocationId: link.id, tutorId: link.tutorId, becameEmpty: !coversActive(current) });
  }
  return affected;
}

/** Canonicalise every link of a learner (see canonicaliseAllocationScopeTx). Returns the ids that changed. */
export async function canonicaliseLearnerLinksTx(tx: DbOrTxClient, learnerId: string): Promise<string[]> {
  const links = await tx
    .select({ id: schema.tutorAllocation.id })
    .from(schema.tutorAllocation)
    .where(and(eq(schema.tutorAllocation.learnerId, learnerId), eq(schema.tutorAllocation.scoped, true)));
  const changed: string[] = [];
  for (const l of links) if (await canonicaliseAllocationScopeTx(tx, l.id)) changed.push(l.id);
  return changed;
}

export interface SwitchCourseInput {
  organizationId: string;
  learnerId: string;
  fromTutorId: string;
  toTutorId: string;
  courseId: string;
  createdBy: string;
}

export interface SwitchCourseResult {
  /** The from-tutor had a link covering the course and it was handed over. */
  switched: boolean;
  /** The to-tutor's link id (existing or newly created), when switched. */
  toAllocationId: string | null;
  /** The to-tutor had no link before this switch. */
  toLinkCreated: boolean;
  /** The from-tutor has no course left, so their link was deleted (their thread was archived). */
  fromLinkRemoved: boolean;
}

/**
 * Hand ONE course of a learner from one tutor to another ("switch only this course"). Runs inside a transaction:
 * the to-tutor gains the course (a new SCOPED link, or the course added to their scope; an unscoped link already
 * covers it), the from-tutor loses it (scoped: row removed; unscoped: narrowed to the learner's other enrolled
 * courses). A from-tutor left with no course loses the link and the thread is archived. Not switched (no covering
 * link) = all-false result, nothing changed.
 */
export async function switchCourseAllocationTx(
  tx: DbOrTxClient,
  input: SwitchCourseInput
): Promise<SwitchCourseResult> {
  const { organizationId, learnerId, fromTutorId, toTutorId, courseId, createdBy } = input;
  const none: SwitchCourseResult = {
    switched: false,
    toAllocationId: null,
    toLinkCreated: false,
    fromLinkRemoved: false
  };

  // Serialise with every other manage-courses / switch / move touching this learner.
  await lockLearnerForUpdateTx(tx, learnerId);

  const [from] = await tx
    .select({ id: schema.tutorAllocation.id, scoped: schema.tutorAllocation.scoped })
    .from(schema.tutorAllocation)
    .where(
      and(
        eq(schema.tutorAllocation.organizationId, organizationId),
        eq(schema.tutorAllocation.tutorId, fromTutorId),
        eq(schema.tutorAllocation.learnerId, learnerId)
      )
    )
    .for('update')
    .limit(1);
  if (!from) return none;
  const fromScope = from.scoped ? ((await listAllocationScopeCourseIds([from.id], tx)).get(from.id) ?? []) : null;
  if (fromScope && !fromScope.includes(courseId)) return none;

  // 1) to-tutor gains the course.
  const [to] = await tx
    .select({ id: schema.tutorAllocation.id, scoped: schema.tutorAllocation.scoped })
    .from(schema.tutorAllocation)
    .where(and(eq(schema.tutorAllocation.tutorId, toTutorId), eq(schema.tutorAllocation.learnerId, learnerId)))
    .for('update')
    .limit(1);
  let toAllocationId: string;
  let toLinkCreated = false;
  if (!to) {
    const [row] = await tx
      .insert(schema.tutorAllocation)
      .values({ organizationId, tutorId: toTutorId, learnerId, createdBy, scoped: true })
      .onConflictDoNothing({ target: [schema.tutorAllocation.tutorId, schema.tutorAllocation.learnerId] })
      .returning({ id: schema.tutorAllocation.id });
    if (row) {
      toAllocationId = row.id;
      toLinkCreated = true;
      await addAllocationScopeCoursesTx(tx, toAllocationId, [courseId]);
    } else {
      // Lost a creation race: use the winner's link and add the course if it is scoped.
      const [raced] = await tx
        .select({ id: schema.tutorAllocation.id, scoped: schema.tutorAllocation.scoped })
        .from(schema.tutorAllocation)
        .where(and(eq(schema.tutorAllocation.tutorId, toTutorId), eq(schema.tutorAllocation.learnerId, learnerId)))
        .for('update')
        .limit(1);
      if (!raced) throw new Error('Allocation link vanished during creation');
      toAllocationId = raced.id;
      if (raced.scoped) await addAllocationScopeCoursesTx(tx, raced.id, [courseId]);
    }
  } else {
    toAllocationId = to.id;
    if (to.scoped) await addAllocationScopeCoursesTx(tx, to.id, [courseId]);
  }

  // 2) from-tutor loses the course.
  let fromLinkRemoved = false;
  if (fromScope) {
    await tx
      .delete(schema.tutorAllocationCourse)
      .where(
        and(eq(schema.tutorAllocationCourse.allocationId, from.id), eq(schema.tutorAllocationCourse.courseId, courseId))
      );
    const enrolledNow = new Set(await listEnrolledCourseIds(learnerId, organizationId, tx));
    fromLinkRemoved = !fromScope.some((id) => id !== courseId && enrolledNow.has(id));
  } else {
    // Narrow to every OTHER course the learner is a member of (enrolled or withdrawn) so withdrawn courses stay covered.
    const rest = (await listMemberCourseIds(learnerId, organizationId, tx)).filter((id) => id !== courseId);
    await replaceAllocationScopeTx(tx, from.id, rest);
    const enrolledNow = new Set(await listEnrolledCourseIds(learnerId, organizationId, tx));
    fromLinkRemoved = !rest.some((id) => enrolledNow.has(id));
  }
  if (fromLinkRemoved) {
    await tx.delete(schema.tutorAllocation).where(eq(schema.tutorAllocation.id, from.id));
    await tx
      .update(schema.messageThread)
      .set({ archivedAt: sql`now()` })
      .where(
        and(
          eq(schema.messageThread.tutorId, fromTutorId),
          eq(schema.messageThread.learnerId, learnerId),
          isNull(schema.messageThread.archivedAt)
        )
      );
  }

  // 3) keep both links canonical (a link covering every enrolled course becomes unscoped).
  await canonicaliseAllocationScopeTx(tx, toAllocationId);
  if (!fromLinkRemoved) await canonicaliseAllocationScopeTx(tx, from.id);

  return { switched: true, toAllocationId, toLinkCreated, fromLinkRemoved };
}

// ── Manage-courses: memberships + course team ────────────────────────────────────────────────────────────────────

/** One of a learner's course memberships (enrolled = role STUDENT, withdrawn = role WITHDRAWN). */
export interface LearnerCourseMembership {
  groupMemberId: string;
  groupId: string;
  courseId: string;
  title: string;
  isPublished: boolean;
  roleId: number;
  status: 'enrolled' | 'withdrawn';
  enrolledAt: string | null;
}

/** Every course of this org the learner is enrolled in OR was withdrawn from (deleted courses excluded), by title. */
export async function listLearnerCourseMemberships(
  learnerId: string,
  organizationId: string,
  client: DbOrTxClient = db
): Promise<LearnerCourseMembership[]> {
  const rows = await client
    .select({
      groupMemberId: schema.groupmember.id,
      groupId: schema.groupmember.groupId,
      courseId: schema.course.id,
      title: schema.course.title,
      isPublished: schema.course.isPublished,
      roleId: schema.groupmember.roleId,
      enrolledAt: schema.groupmember.createdAt
    })
    .from(schema.groupmember)
    .innerJoin(schema.course, eq(schema.course.groupId, schema.groupmember.groupId))
    .innerJoin(schema.group, eq(schema.group.id, schema.groupmember.groupId))
    .where(
      and(
        eq(schema.groupmember.profileId, learnerId),
        inArray(schema.groupmember.roleId, [ROLE_STUDENT_ID, ROLE_WITHDRAWN_ID]),
        eq(schema.group.organizationId, organizationId),
        ne(schema.course.status, 'DELETED')
      )
    )
    .orderBy(asc(schema.course.title), asc(schema.course.id));
  return rows.map((r) => ({
    ...r,
    isPublished: !!r.isPublished,
    roleId: Number(r.roleId),
    status: Number(r.roleId) === ROLE_WITHDRAWN_ID ? ('withdrawn' as const) : ('enrolled' as const)
  }));
}

/** The org's non-deleted courses (id, title, publish flag) — the pool of courses an admin can add a learner to. */
export async function listOrgCourseOptions(
  organizationId: string,
  client: DbOrTxClient = db
): Promise<{ courseId: string; title: string; isPublished: boolean }[]> {
  const rows = await client
    .select({ courseId: schema.course.id, title: schema.course.title, isPublished: schema.course.isPublished })
    .from(schema.course)
    .innerJoin(schema.group, eq(schema.group.id, schema.course.groupId))
    .where(and(eq(schema.group.organizationId, organizationId), ne(schema.course.status, 'DELETED')))
    .orderBy(asc(schema.course.title), asc(schema.course.id));
  return rows.map((r) => ({ ...r, isPublished: !!r.isPublished }));
}

export interface CourseTeamTutor {
  courseId: string;
  tutorId: string;
  /** Real name (user.name) falling back to the profile handle. */
  name: string | null;
  email: string | null;
  /** ACTIVE | DEACTIVATED. */
  status: string | null;
}

/** Course-team TUTORS (groupmember role TUTOR) of each given course, by name. An empty list is an empty map. */
export async function listCourseTeamTutors(
  courseIds: string[],
  client: DbOrTxClient = db
): Promise<Map<string, CourseTeamTutor[]>> {
  const out = new Map<string, CourseTeamTutor[]>();
  if (courseIds.length === 0) return out;
  const rows = await client
    .select({
      courseId: schema.course.id,
      tutorId: schema.groupmember.profileId,
      name: sql<string | null>`coalesce(nullif(btrim(${schema.user.name}), ''), ${schema.profile.fullname})`,
      email: schema.profile.email,
      status: schema.profile.status
    })
    .from(schema.course)
    .innerJoin(
      schema.groupmember,
      and(eq(schema.groupmember.groupId, schema.course.groupId), eq(schema.groupmember.roleId, ROLE_TUTOR_ID))
    )
    .innerJoin(schema.profile, eq(schema.profile.id, schema.groupmember.profileId))
    .leftJoin(schema.user, eq(schema.user.id, schema.groupmember.profileId))
    .where(inArray(schema.course.id, courseIds))
    .orderBy(
      asc(sql`lower(coalesce(${schema.user.name}, ${schema.profile.fullname}))`),
      asc(schema.groupmember.profileId)
    );
  for (const r of rows) {
    if (!r.tutorId) continue;
    const entry: CourseTeamTutor = {
      courseId: r.courseId,
      tutorId: r.tutorId,
      name: r.name,
      email: r.email,
      status: r.status
    };
    const list = out.get(r.courseId);
    if (list) list.push(entry);
    else out.set(r.courseId, [entry]);
  }
  return out;
}

/** Lock the learner's profile row for the rest of the transaction (serialises concurrent manage-courses saves). */
export async function lockLearnerForUpdateTx(tx: DbOrTxClient, learnerId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: schema.profile.id })
    .from(schema.profile)
    .where(eq(schema.profile.id, learnerId))
    .for('update');
  return rows.length > 0;
}

/** A learner's membership row in one course (any role), or null. */
export async function getLearnerCourseMembershipTx(
  tx: DbOrTxClient,
  learnerId: string,
  courseId: string
): Promise<{ groupMemberId: string; groupId: string; roleId: number } | null> {
  const [row] = await tx
    .select({
      groupMemberId: schema.groupmember.id,
      groupId: schema.groupmember.groupId,
      roleId: schema.groupmember.roleId
    })
    .from(schema.groupmember)
    .innerJoin(schema.course, eq(schema.course.groupId, schema.groupmember.groupId))
    .where(and(eq(schema.course.id, courseId), eq(schema.groupmember.profileId, learnerId)))
    .limit(1);
  return row ? { ...row, roleId: Number(row.roleId) } : null;
}

/** Withdraw a learner from a course: role STUDENT -> WITHDRAWN (the row, work, marks and certificate are kept). Returns the member id, or null when they were not enrolled. */
export async function withdrawCourseMembershipTx(
  tx: DbOrTxClient,
  learnerId: string,
  courseId: string
): Promise<string | null> {
  return swapMembershipRoleTx(tx, learnerId, courseId, ROLE_STUDENT_ID, ROLE_WITHDRAWN_ID);
}

/** Re-enrol a withdrawn learner: role WITHDRAWN -> STUDENT (everything returns). Returns the member id, or null when they were not withdrawn. */
export async function reenrolCourseMembershipTx(
  tx: DbOrTxClient,
  learnerId: string,
  courseId: string
): Promise<string | null> {
  return swapMembershipRoleTx(tx, learnerId, courseId, ROLE_WITHDRAWN_ID, ROLE_STUDENT_ID);
}

async function swapMembershipRoleTx(
  tx: DbOrTxClient,
  learnerId: string,
  courseId: string,
  fromRole: number,
  toRole: number
): Promise<string | null> {
  const [member] = await tx
    .select({ id: schema.groupmember.id })
    .from(schema.groupmember)
    .innerJoin(schema.course, eq(schema.course.groupId, schema.groupmember.groupId))
    .where(
      and(
        eq(schema.course.id, courseId),
        eq(schema.groupmember.profileId, learnerId),
        eq(schema.groupmember.roleId, fromRole)
      )
    )
    .limit(1);
  if (!member) return null;
  const [updated] = await tx
    .update(schema.groupmember)
    .set({ roleId: toRole })
    .where(and(eq(schema.groupmember.id, member.id), eq(schema.groupmember.roleId, fromRole)))
    .returning({ id: schema.groupmember.id });
  return updated?.id ?? null;
}

/** Enrol a learner in a course as STUDENT (new membership row). Returns the member id, or null when a row already exists (any role). */
export async function insertStudentMembershipTx(
  tx: DbOrTxClient,
  input: { courseId: string; learnerId: string; email?: string | null }
): Promise<string | null> {
  const [course] = await tx
    .select({ groupId: schema.course.groupId })
    .from(schema.course)
    .where(eq(schema.course.id, input.courseId))
    .limit(1);
  if (!course?.groupId) return null;
  const [row] = await tx
    .insert(schema.groupmember)
    .values({
      groupId: course.groupId,
      profileId: input.learnerId,
      roleId: ROLE_STUDENT_ID,
      email: input.email ?? undefined
    })
    .onConflictDoNothing()
    .returning({ id: schema.groupmember.id });
  return row?.id ?? null;
}

/**
 * Add a tutor to a course's team (groupmember role TUTOR). Idempotent: already a team tutor = no-op. An existing
 * STUDENT/WITHDRAWN membership is promoted to TUTOR (same as setTutorCourseAssignments); a course ADMIN is left alone. Returns whether anything changed.
 */
export async function addTutorToCourseTeamTx(
  tx: DbOrTxClient,
  input: { courseId: string; tutorId: string; email?: string | null }
): Promise<{ added: boolean }> {
  const [course] = await tx
    .select({ groupId: schema.course.groupId })
    .from(schema.course)
    .where(eq(schema.course.id, input.courseId))
    .limit(1);
  if (!course?.groupId) return { added: false };
  const [existing] = await tx
    .select({ id: schema.groupmember.id, roleId: schema.groupmember.roleId })
    .from(schema.groupmember)
    .where(and(eq(schema.groupmember.groupId, course.groupId), eq(schema.groupmember.profileId, input.tutorId)))
    .limit(1);
  if (existing) {
    // Already on the team (TUTOR) or a course ADMIN — never demote.
    if (Number(existing.roleId) === ROLE_TUTOR_ID || Number(existing.roleId) === 1) return { added: false };
    await tx.update(schema.groupmember).set({ roleId: ROLE_TUTOR_ID }).where(eq(schema.groupmember.id, existing.id));
    return { added: true };
  }
  await tx.insert(schema.groupmember).values({
    groupId: course.groupId,
    profileId: input.tutorId,
    roleId: ROLE_TUTOR_ID,
    email: input.email ?? undefined
  });
  return { added: true };
}
