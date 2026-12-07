import { vi } from 'vitest';

// In-memory stand-in for `@cio/db/queries/allocation`, implementing the PER-COURSE SCOPE semantics documented in
// docs/ACCESS.md §8 — so the allocation-course-scope matrix drives the REAL guard/service code against the real rule
// without ever touching a database:
//
//   • a tutor↔learner link is UNSCOPED ('all' = every course the learner is in) or SCOPED (a Set of course ids;
//     an EMPTY set reaches nothing — fails closed);
//   • WITH a courseId a question is "does the link cover that course?"; WITHOUT one it is "is there ANY link?"
//     (messaging / identity only).
//
// Mirror of packages/db/src/queries/allocation/allocation.ts. Shared by allocation-course-scope(.views).test.ts.
// NEVER import a real db module here.

export type FakeScope = 'all' | Set<string>;

export const fake = {
  /** `${tutorId}|${learnerId}` → scope, in insertion (= allocation age) order. */
  links: new Map<string, FakeScope>(),
  /** learnerId → course ids the learner is enrolled in (STUDENT). */
  enrolled: new Map<string, Set<string>>(),
  names: new Map<string, string>(),
  reset() {
    this.links.clear();
    this.enrolled.clear();
    this.names.clear();
  },
  link(tutorId: string, learnerId: string, scope: FakeScope) {
    this.links.set(`${tutorId}|${learnerId}`, scope);
  },
  enrol(learnerId: string, ...courseIds: string[]) {
    const cur = this.enrolled.get(learnerId) ?? new Set<string>();
    for (const c of courseIds) cur.add(c);
    this.enrolled.set(learnerId, cur);
  },
  emailOf: (tutorId: string) => `${tutorId}@tutors.test`
};

const covers = (scope: FakeScope | undefined, courseId?: string): boolean =>
  scope !== undefined && (courseId === undefined || scope === 'all' || scope.has(courseId));

const copy = (s: FakeScope): FakeScope => (s === 'all' ? 'all' : new Set(s));

export function makeAllocationModule() {
  return {
    isTutorAllocatedToLearner: vi.fn(async (tutorId: string, learnerId: string, courseId?: string) =>
      covers(fake.links.get(`${tutorId}|${learnerId}`), courseId)
    ),
    getTutorCourseScope: vi.fn(async (tutorId: string, learnerId: string) => {
      const s = fake.links.get(`${tutorId}|${learnerId}`);
      return s === undefined ? null : copy(s);
    }),
    getTutorScopesForLearners: vi.fn(async (tutorId: string, learnerIds?: string[]) => {
      const out = new Map<string, FakeScope>();
      for (const [key, scope] of fake.links) {
        const [t, l] = key.split('|');
        if (t !== tutorId) continue;
        if (learnerIds && !learnerIds.includes(l)) continue;
        out.set(l, copy(scope));
      }
      return out;
    }),
    listTutorsForLearner: vi.fn(async (learnerId: string, courseId?: string) => {
      const out: { tutorId: string; email: string | null }[] = [];
      for (const [key, scope] of fake.links) {
        const [t, l] = key.split('|');
        if (l === learnerId && covers(scope, courseId)) out.push({ tutorId: t, email: fake.emailOf(t) });
      }
      return out;
    }),
    listAllocatedLearnerIdsForCourse: vi.fn(async (tutorId: string, courseId: string) => {
      const out: string[] = [];
      for (const [key, scope] of fake.links) {
        const [t, l] = key.split('|');
        if (t === tutorId && fake.enrolled.get(l)?.has(courseId) && covers(scope, courseId)) out.push(l);
      }
      return out;
    }),
    listLearnersForTutor: vi.fn(async (tutorId: string) => {
      const out: { learnerId: string; name: string | null; email: string | null }[] = [];
      for (const key of fake.links.keys()) {
        const [t, l] = key.split('|');
        if (t === tutorId) out.push({ learnerId: l, name: fake.names.get(l) ?? l, email: `${l}@learners.test` });
      }
      return out;
    }),
    listAllocatedLearnersForOrg: vi.fn(async () => {
      const ids = [...new Set([...fake.links.keys()].map((k) => k.split('|')[1]))];
      return ids.map((l) => ({ learnerId: l, name: fake.names.get(l) ?? l, email: `${l}@learners.test` }));
    }),
    listAllocatedLearnerIdsByTutors: vi.fn(async (tutorIds: string[]) => {
      const out = new Map<string, string[]>();
      for (const key of fake.links.keys()) {
        const [t, l] = key.split('|');
        if (!tutorIds.includes(t)) continue;
        out.set(t, [...(out.get(t) ?? []), l]);
      }
      return out;
    }),
    isCourseTutorForLearner: vi.fn(async () => false),
    isCourseTutor: vi.fn(async () => false)
  };
}
