import { vi } from 'vitest';

// Stateful in-memory stand-in for the `@cio/db/queries/allocation` functions the manage-courses service uses
// (membership + tutor-link + scope + course-team). It mirrors the semantics of
// packages/db/src/queries/allocation/allocation.ts so the SERVICE logic (learner-courses.ts) can be asserted on the
// resulting state — enrolments, withdrawals, link scopes, archived threads — without a database. The tx boundary is
// emulated with a snapshot/restore (see `runInTransaction`), so rollback behaviour is testable too.
// NEVER import a real db module here.

export const ROLE_TUTOR = 2;
export const ROLE_STUDENT = 3;
export const ROLE_WITHDRAWN = 5;

interface Membership {
  groupMemberId: string;
  roleId: number;
}
interface Link {
  allocationId: string;
  learnerId: string;
  tutorId: string;
  scoped: boolean;
  courseIds: Set<string>;
  seq: number;
}
interface CourseRow {
  title: string;
  isPublished: boolean;
  orgId: string;
}
interface TutorRow {
  name: string;
  status: 'ACTIVE' | 'DEACTIVATED';
  roleId: number;
}

export interface Snapshot {
  memberships: [string, Membership][];
  links: [string, { link: Link; courseIds: string[] }][];
  teams: [string, string[]][];
}

export const state = {
  orgId: 'org-1',
  courses: new Map<string, CourseRow>(),
  /** `${learnerId}|${courseId}` */
  memberships: new Map<string, Membership>(),
  links: new Map<string, Link>(), // by allocationId
  teams: new Map<string, Set<string>>(), // courseId -> tutor ids
  tutors: new Map<string, TutorRow>(),
  /** memberId (organizationmember id) -> { profileId, orgId } */
  orgMembers: new Map<number, { profileId: string; orgId: string }>(),
  /** profileId -> org role id (3 learner / 2 tutor) per org: `${orgId}|${profileId}` */
  orgRoles: new Map<string, number>(),
  archived: [] as [string, string][],
  /** Gecko-only: learners with an ACTIVE apprenticeship (appr_enrolment.withdrawn_at is null). */
  apprentices: new Set<string>(),
  seq: 0,
  nextId: 0,
  /** Test hook: throw inside the named function to simulate a mid-transaction failure. */
  failOn: null as string | null,
  reset() {
    this.courses.clear();
    this.memberships.clear();
    this.links.clear();
    this.teams.clear();
    this.tutors.clear();
    this.orgMembers.clear();
    this.orgRoles.clear();
    this.archived = [];
    this.apprentices.clear();
    this.seq = 0;
    this.nextId = 0;
    this.failOn = null;
  },
  newId(prefix: string) {
    return `${prefix}-${++this.nextId}`;
  },
  addCourse(courseId: string, title: string, opts: { isPublished?: boolean; orgId?: string } = {}) {
    this.courses.set(courseId, { title, isPublished: opts.isPublished ?? true, orgId: opts.orgId ?? this.orgId });
    if (!this.teams.has(courseId)) this.teams.set(courseId, new Set());
  },
  addTutor(tutorId: string, name: string, opts: { status?: 'ACTIVE' | 'DEACTIVATED'; teams?: string[] } = {}) {
    this.tutors.set(tutorId, { name, status: opts.status ?? 'ACTIVE', roleId: ROLE_TUTOR });
    this.orgRoles.set(`${this.orgId}|${tutorId}`, ROLE_TUTOR);
    for (const c of opts.teams ?? []) this.teams.get(c)?.add(tutorId);
  },
  addLearner(learnerId: string, memberId: number, orgId = this.orgId) {
    this.orgMembers.set(memberId, { profileId: learnerId, orgId });
    this.orgRoles.set(`${orgId}|${learnerId}`, ROLE_STUDENT);
  },
  enrol(learnerId: string, courseId: string, roleId = ROLE_STUDENT) {
    this.memberships.set(`${learnerId}|${courseId}`, { groupMemberId: this.newId('gm'), roleId });
  },
  /** Mark the learner as having an active apprenticeship: their UNSCOPED links are the named tutors. */
  makeApprentice(learnerId: string) {
    this.apprentices.add(learnerId);
  },
  link(learnerId: string, tutorId: string, scope: 'all' | string[]) {
    const id = this.newId('alloc');
    this.links.set(id, {
      allocationId: id,
      learnerId,
      tutorId,
      scoped: scope !== 'all',
      courseIds: new Set(scope === 'all' ? [] : scope),
      seq: ++this.seq
    });
    return id;
  },
  linksOf(learnerId: string) {
    return [...this.links.values()]
      .filter((l) => l.learnerId === learnerId)
      .sort((a, b) => a.seq - b.seq)
      .map((l) => ({
        allocationId: l.allocationId,
        tutorId: l.tutorId,
        scoped: l.scoped,
        courseIds: [...l.courseIds].sort()
      }));
  },
  /** Simple view: tutorId -> 'all' | sorted course ids. */
  scopes(learnerId: string): Record<string, 'all' | string[]> {
    return Object.fromEntries(this.linksOf(learnerId).map((l) => [l.tutorId, l.scoped ? l.courseIds : 'all']));
  },
  roleOf(learnerId: string, courseId: string): number | null {
    return this.memberships.get(`${learnerId}|${courseId}`)?.roleId ?? null;
  },
  snapshot(): Snapshot {
    return {
      memberships: [...this.memberships].map(([k, v]) => [k, { ...v }]),
      links: [...this.links].map(([k, l]) => [k, { link: { ...l }, courseIds: [...l.courseIds] }]),
      teams: [...this.teams].map(([k, v]) => [k, [...v]])
    };
  },
  restore(s: Snapshot) {
    this.memberships = new Map(s.memberships);
    this.links = new Map(s.links.map(([k, v]) => [k, { ...v.link, courseIds: new Set(v.courseIds) }]));
    this.teams = new Map(s.teams.map(([k, v]) => [k, new Set(v)]));
  }
};

/** Enrolled AND withdrawn courses (a withdrawn course can come back, so it still counts as "a course of the learner"). */
const memberOf = (learnerId: string) =>
  [...state.memberships]
    .filter(([k, m]) => k.startsWith(`${learnerId}|`) && [ROLE_STUDENT, ROLE_WITHDRAWN].includes(m.roleId))
    .map(([k]) => k.split('|')[1]);

function maybeFail(name: string) {
  if (state.failOn === name) throw new Error(`boom in ${name}`);
}

/** Drop-in for `@cio/db/drizzle` runInTransaction with rollback on throw. */
export async function runInTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
  const snap = state.snapshot();
  const archivedBefore = [...state.archived];
  try {
    return await fn({ __tx: true, execute: async () => undefined });
  } catch (e) {
    state.restore(snap);
    state.archived = archivedBefore;
    throw e;
  }
}

export function makeLearnerCoursesAllocationModule() {
  return {
    getOrgMemberRoleId: vi.fn(
      async (orgId: string, profileId: string) => state.orgRoles.get(`${orgId}|${profileId}`) ?? null
    ),
    getOrgMemberRoleAndStatus: vi.fn(async (orgId: string, profileId: string) => {
      const roleId = state.orgRoles.get(`${orgId}|${profileId}`);
      if (roleId === undefined) return null;
      return { roleId, status: state.tutors.get(profileId)?.status ?? 'ACTIVE' };
    }),
    listLearnerCourseMemberships: vi.fn(async (learnerId: string, orgId: string) =>
      [...state.memberships]
        .filter(([k, m]) => k.startsWith(`${learnerId}|`) && [ROLE_STUDENT, ROLE_WITHDRAWN].includes(m.roleId))
        .map(([k, m]) => {
          const courseId = k.split('|')[1];
          const c = state.courses.get(courseId)!;
          return {
            groupMemberId: m.groupMemberId,
            groupId: `g-${courseId}`,
            courseId,
            title: c.title,
            isPublished: c.isPublished,
            roleId: m.roleId,
            status: m.roleId === ROLE_WITHDRAWN ? ('withdrawn' as const) : ('enrolled' as const),
            enrolledAt: null,
            _org: orgId
          };
        })
        .sort((a, b) => a.title.localeCompare(b.title))
    ),
    listTutorLinksForLearners: vi.fn(async (learnerIds: string[]) =>
      learnerIds.flatMap((learnerId) =>
        [...state.links.values()]
          .filter((l) => l.learnerId === learnerId)
          .sort((a, b) => a.seq - b.seq)
          .map((l) => ({
            allocationId: l.allocationId,
            learnerId,
            tutorId: l.tutorId,
            tutorName: state.tutors.get(l.tutorId)?.name ?? null,
            tutorEmail: `${l.tutorId}@tutors.test`,
            tutorStatus: state.tutors.get(l.tutorId)?.status ?? null,
            scoped: l.scoped,
            courseIds: l.scoped ? [...l.courseIds] : [],
            createdAt: String(l.seq)
          }))
      )
    ),
    listOrgCourseOptions: vi.fn(async (orgId: string) =>
      [...state.courses]
        .filter(([, c]) => c.orgId === orgId)
        .map(([courseId, c]) => ({ courseId, title: c.title, isPublished: c.isPublished }))
        .sort((a, b) => a.title.localeCompare(b.title))
    ),
    listCourseTeamTutors: vi.fn(async (courseIds: string[]) => {
      const out = new Map<
        string,
        { courseId: string; tutorId: string; name: string | null; email: string | null; status: string | null }[]
      >();
      for (const courseId of courseIds) {
        const ids = [...(state.teams.get(courseId) ?? [])];
        if (ids.length === 0) continue;
        out.set(
          courseId,
          ids.map((tutorId) => ({
            courseId,
            tutorId,
            name: state.tutors.get(tutorId)?.name ?? null,
            email: `${tutorId}@tutors.test`,
            status: state.tutors.get(tutorId)?.status ?? null
          }))
        );
      }
      return out;
    }),
    listMemberCourseIds: vi.fn(async (learnerId: string) => memberOf(learnerId)),
    listEnrolledCourseIds: vi.fn(async (learnerId: string) =>
      memberOf(learnerId).filter((c) => state.memberships.get(`${learnerId}|${c}`)?.roleId === ROLE_STUDENT)
    ),
    lockLearnerForUpdateTx: vi.fn(async (_tx: unknown, learnerId: string) =>
      [...state.orgMembers.values()].some((m) => m.profileId === learnerId)
    ),
    getLearnerCourseMembershipTx: vi.fn(async (_tx: unknown, learnerId: string, courseId: string) => {
      const m = state.memberships.get(`${learnerId}|${courseId}`);
      return m ? { groupMemberId: m.groupMemberId, groupId: `g-${courseId}`, roleId: m.roleId } : null;
    }),
    insertStudentMembershipTx: vi.fn(async (_tx: unknown, input: { courseId: string; learnerId: string }) => {
      maybeFail('insertStudentMembershipTx');
      const key = `${input.learnerId}|${input.courseId}`;
      if (state.memberships.has(key)) return null;
      state.enrol(input.learnerId, input.courseId);
      return state.memberships.get(key)!.groupMemberId;
    }),
    withdrawCourseMembershipTx: vi.fn(async (_tx: unknown, learnerId: string, courseId: string) => {
      const m = state.memberships.get(`${learnerId}|${courseId}`);
      if (!m || m.roleId !== ROLE_STUDENT) return null;
      m.roleId = ROLE_WITHDRAWN; // the ROW is kept — only the role changes
      return m.groupMemberId;
    }),
    reenrolCourseMembershipTx: vi.fn(async (_tx: unknown, learnerId: string, courseId: string) => {
      const m = state.memberships.get(`${learnerId}|${courseId}`);
      if (!m || m.roleId !== ROLE_WITHDRAWN) return null;
      m.roleId = ROLE_STUDENT;
      return m.groupMemberId;
    }),
    getTutorCourseScope: vi.fn(async (tutorId: string, learnerId: string) => {
      const l = [...state.links.values()].find((x) => x.tutorId === tutorId && x.learnerId === learnerId);
      if (!l) return null;
      return l.scoped ? new Set(l.courseIds) : 'all';
    }),
    setTutorScopeForLearnerTx: vi.fn(
      async (
        _tx: unknown,
        input: { learnerId: string; tutorId: string; scope: 'all' | string[] }
      ): Promise<{ allocationId: string; created: boolean; changed: boolean }> => {
        maybeFail('setTutorScopeForLearnerTx');
        const existing = [...state.links.values()].find(
          (x) => x.tutorId === input.tutorId && x.learnerId === input.learnerId
        );
        if (!existing) {
          const id = state.link(input.learnerId, input.tutorId, input.scope);
          return { allocationId: id, created: true, changed: true };
        }
        if (input.scope === 'all') {
          if (!existing.scoped) return { allocationId: existing.allocationId, created: false, changed: false };
          existing.scoped = false;
          existing.courseIds.clear();
          return { allocationId: existing.allocationId, created: false, changed: true };
        }
        const same =
          existing.scoped &&
          existing.courseIds.size === input.scope.length &&
          input.scope.every((c) => existing.courseIds.has(c));
        if (same) return { allocationId: existing.allocationId, created: false, changed: false };
        existing.scoped = true;
        existing.courseIds = new Set(input.scope);
        return { allocationId: existing.allocationId, created: false, changed: true };
      }
    ),
    excludeCourseFromOtherLinksTx: vi.fn(
      async (
        _tx: unknown,
        input: {
          learnerId: string;
          courseId: string;
          exceptTutorId?: string;
          enrolledCourseIds: string[];
          activeCourseIds?: string[];
          narrowUnscoped: boolean;
          protectedTutorIds?: ReadonlySet<string>;
        }
      ) => {
        const out: { allocationId: string; tutorId: string; becameEmpty: boolean }[] = [];
        const active = new Set(
          (input.activeCourseIds ?? input.enrolledCourseIds).filter((id) => id !== input.courseId)
        );
        for (const l of state.links.values()) {
          if (l.learnerId !== input.learnerId) continue;
          if (input.exceptTutorId && l.tutorId === input.exceptTutorId) continue;
          if (input.protectedTutorIds?.has(l.tutorId)) continue; // named (apprenticeship) tutor: never touched
          if (!l.scoped) {
            if (!input.narrowUnscoped) continue;
            const rest = input.enrolledCourseIds.filter((id) => id !== input.courseId);
            l.scoped = true;
            l.courseIds = new Set(rest);
            out.push({
              allocationId: l.allocationId,
              tutorId: l.tutorId,
              becameEmpty: !rest.some((id) => active.has(id))
            });
            continue;
          }
          if (!l.courseIds.has(input.courseId)) continue;
          const wasOnly = l.courseIds.size === 1;
          l.courseIds.delete(input.courseId);
          out.push({
            allocationId: l.allocationId,
            tutorId: l.tutorId,
            becameEmpty: ![...l.courseIds].some((id) => active.has(id)) || wasOnly
          });
        }
        return out;
      }
    ),
    listProtectedNamedTutorIds: vi.fn(async (learnerId: string) =>
      state.apprentices.has(learnerId)
        ? [...state.links.values()].filter((l) => l.learnerId === learnerId && !l.scoped).map((l) => l.tutorId)
        : []
    ),
    deleteAllocationByIdTx: vi.fn(async (_tx: unknown, id: string) => {
      const l = state.links.get(id);
      state.links.delete(id);
      return l ?? null;
    }),
    canonicaliseLearnerLinksTx: vi.fn(async (_tx: unknown, learnerId: string) => {
      const changed: string[] = [];
      const enrolled = memberOf(learnerId); // canonical = covers every course the learner is a member of (incl. withdrawn)
      for (const l of state.links.values()) {
        if (l.learnerId !== learnerId || !l.scoped) continue;
        if (l.courseIds.size === 0 || enrolled.length === 0 || !enrolled.every((c) => l.courseIds.has(c))) continue;
        l.scoped = false;
        l.courseIds.clear();
        changed.push(l.allocationId);
      }
      return changed;
    }),
    addTutorToCourseTeamTx: vi.fn(async (_tx: unknown, input: { courseId: string; tutorId: string }) => {
      const team = state.teams.get(input.courseId);
      if (!team) return { added: false };
      if (team.has(input.tutorId)) return { added: false };
      team.add(input.tutorId);
      return { added: true };
    })
  };
}
