import type { AllocationScope } from '@cio/db/queries/allocation';

// Per-course tutor scope helpers (pure - no DB). A tutor-learner link is UNSCOPED ('all' - every course of the
// learner, every pre-existing row) or SCOPED (only the listed courses; an empty set = no course access). Callers only
// filter when at least one of the tutor's links is actually scoped, so the unscoped path stays untouched.

/** learnerId -> the tutor's scope on that learner (one tutor). */
export type TutorScopeMap = Map<string, AllocationScope>;

/** Does this scope cover the course? A missing scope (no link) fails closed. */
export function scopeCoversCourse(scope: AllocationScope | undefined, courseId: string): boolean {
  if (scope === undefined) return false;
  return scope === 'all' || scope.has(courseId);
}

/** Does the scope reach ANY course? (A scoped link with an empty course set reaches nothing.) */
export function scopeReachesAnyCourse(scope: AllocationScope | undefined): boolean {
  return scope === 'all' || (scope instanceof Set && scope.size > 0);
}

/** True when at least one link is scoped (so filtering is needed). With none, every path stays exactly as before. */
export function hasScopedLinks(scopes: TutorScopeMap): boolean {
  for (const s of scopes.values()) if (s !== 'all') return true;
  return false;
}
