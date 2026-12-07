// The ONE place role identifiers live. Schema, the actor resolver, guards, and UI
// all import from here — no role literals scattered elsewhere.
//
// PearlLMS has four roles. They reuse ClassroomIO's existing `role` table ids so the
// org-member role storage and multi-tenant structure stay intact:
//   Admin=1, Tutor=2, Learner=3 (== the legacy STUDENT id), Manager=4 (added Phase 1).
//
// WITHDRAWN=5 is a COURSE-membership-only marker (groupmember.role_id): a learner whose enrolment was
// withdrawn keeps the row (so marks/progress/certificates survive) but is no longer a STUDENT (3), so every
// `role_id = 3` query excludes them. It is never an organizationmember role and never an actor role.

export const ROLE = {
  ADMIN: 1,
  TUTOR: 2,
  STUDENT: 3,
  LEARNER: 3,
  MANAGER: 4,
  WITHDRAWN: 5
} as const;

export type RoleId = 1 | 2 | 3 | 4 | 5;

/** Canonical PearlLMS role names. */
export type Role = 'ADMIN' | 'MANAGER' | 'TUTOR' | 'LEARNER';

/** roleId → canonical name. */
export const ROLE_NAME: Record<RoleId, Role | 'WITHDRAWN'> = {
  1: 'ADMIN',
  4: 'MANAGER',
  2: 'TUTOR',
  3: 'LEARNER',
  5: 'WITHDRAWN'
};

export function roleIdToName(id: number | null | undefined): Role | null {
  if (id == null) return null;
  const name = ROLE_NAME[id as RoleId];
  // WITHDRAWN is a course-membership marker, not an account role — it has no canonical Role name.
  return name && name !== 'WITHDRAWN' ? name : null;
}

/** Account/membership status. Deactivated users are denied at the actor resolver. */
export const MEMBER_STATUS = {
  ACTIVE: 'ACTIVE',
  DEACTIVATED: 'DEACTIVATED'
} as const;

export type MemberStatus = (typeof MEMBER_STATUS)[keyof typeof MEMBER_STATUS];
