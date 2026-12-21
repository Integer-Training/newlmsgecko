import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Manage-courses rollout safety (docs/DEPLOY.md, docs/RUNBOOK.md): migration 0044 must be ADDITIVE and IDEMPOTENT
// (the migrate service applies it before the new image starts; the previous image must keep working against the new
// schema), and every membership read that decides "is this learner enrolled / a member" must exclude the WITHDRAWN
// role. Source-level guards — no database needed.
const root = path.resolve(__dirname, '../../../../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

describe('migration 0044_allocation_course_scope.sql — additive + idempotent', () => {
  // Strip SQL comments so the prose in the header can't trip the checks.
  const sql = read('packages/db/src/migrations/0044_allocation_course_scope.sql')
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n');

  it('adds the scoped flag defaulting to FALSE (every existing link stays "all courses")', () => {
    expect(sql).toMatch(
      /ALTER TABLE "tutor_allocation" ADD COLUMN IF NOT EXISTS "scoped" boolean DEFAULT false NOT NULL/
    );
  });

  it('creates tutor_allocation_course with a composite PK and cascading FKs, guarded by IF NOT EXISTS', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "tutor_allocation_course"/);
    expect(sql).toMatch(/PRIMARY KEY\("allocation_id","course_id"\)/);
    expect(sql).toMatch(/REFERENCES "public"\."tutor_allocation"\("id"\) ON DELETE cascade/);
    expect(sql).toMatch(/REFERENCES "public"\."course"\("id"\) ON DELETE cascade/);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS "idx_tutor_allocation_course_course"/);
  });

  it('seeds role 5 WITHDRAWN with ON CONFLICT DO NOTHING', () => {
    expect(sql).toMatch(/INSERT INTO "role" \("id", "type", "description"\) VALUES \(5, 'WITHDRAWN'/);
    expect(sql).toMatch(/ON CONFLICT \("id"\) DO NOTHING/);
  });

  it('is purely additive: no DROP / DELETE / UPDATE / TRUNCATE / RENAME / ALTER ... TYPE, no backfill', () => {
    // (the FK referential actions `ON DELETE cascade ON UPDATE no action` are declarations, not statements)
    const statements = sql.replace(/ON (DELETE|UPDATE) (cascade|no action)/gi, '');
    expect(statements).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
    expect(sql).not.toMatch(/ALTER COLUMN/i);
    // every CREATE / ADD COLUMN statement is guarded
    for (const stmt of sql.split('--> statement-breakpoint')) {
      if (/CREATE (TABLE|INDEX)/i.test(stmt)) expect(stmt).toMatch(/IF NOT EXISTS/i);
      if (/ADD COLUMN/i.test(stmt)) expect(stmt).toMatch(/IF NOT EXISTS/i);
    }
  });

  it('is registered in the drizzle journal (at idx 44, after 0043) and has a snapshot', () => {
    const journal = JSON.parse(read('packages/db/src/migrations/meta/_journal.json')) as {
      entries: { idx: number; tag: string }[];
    };
    // Later migrations (0045+) follow it, so assert its slot rather than "last entry".
    const entry = journal.entries.find((e) => e.tag === '0044_allocation_course_scope');
    expect(entry?.idx).toBe(44);
    expect(read('packages/db/src/migrations/meta/0044_snapshot.json')).toContain('tutor_allocation_course');
  });
});

describe('every membership read excludes the WITHDRAWN role', () => {
  const group = read('packages/db/src/queries/group/group.ts');

  it('isUserCourseMember / isCourseGroupMember / isUserCourseMemberOrOrgAdmin / getGroupMemberIdByCourseAndProfile', () => {
    // the four membership predicates each carry the role-5 exclusion
    expect((group.match(/ne\(schema\.groupmember\.roleId, ROLE\.WITHDRAWN\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
    for (const fn of [
      'export const isUserCourseMember =',
      'export const isCourseGroupMember =',
      'export const isUserCourseMemberOrOrgAdmin =',
      'export const getGroupMemberIdByCourseAndProfile ='
    ]) {
      const i = group.indexOf(fn);
      expect(i, fn).toBeGreaterThan(-1);
      // within the function body (up to the next top-level export) the exclusion must appear
      const rest = group.slice(i + fn.length);
      const next = rest.search(/\nexport /);
      const body = next === -1 ? rest : rest.slice(0, next);
      expect(body, fn).toContain('ROLE.WITHDRAWN');
    }
  });

  it('WITHDRAWN is a course-membership marker only: 5 in ROLE, never an actor role name', () => {
    const roles = read('packages/utils/src/constants/roles.ts');
    expect(roles).toMatch(/WITHDRAWN: 5/);
    expect(roles).toMatch(/export type Role = 'ADMIN' \| 'MANAGER' \| 'TUTOR' \| 'LEARNER';/);
  });
});

describe('allocation writes serialise on the learner row (review fixes)', () => {
  const src = read('packages/db/src/queries/allocation/allocation.ts');
  const fnBody = (name: string) => {
    const i = src.indexOf(`export async function ${name}`);
    expect(i, name).toBeGreaterThan(-1);
    const rest = src.slice(i + 20);
    const next = rest.search(/\nexport /);
    return next === -1 ? rest : rest.slice(0, next);
  };

  it('switchCourseAllocationTx locks the learner BEFORE it reads or writes any link', () => {
    const body = fnBody('switchCourseAllocationTx');
    const lock = body.indexOf('lockLearnerForUpdateTx(tx, learnerId)');
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(body.indexOf('tx\n    .select'));
    expect(lock).toBeLessThan(body.indexOf('.for('));
  });

  it('moveAllocationsTx locks every affected learner (sorted, deadlock-safe) before locking links', () => {
    const body = fnBody('moveAllocationsTx');
    const lock = body.indexOf('lockLearnerForUpdateTx(tx, id)');
    expect(lock).toBeGreaterThan(-1);
    expect(body).toContain('.sort()');
    expect(lock).toBeLessThan(body.indexOf(".for('update')"));
  });

  it('the switch target link insert tolerates a creation race (onConflictDoNothing)', () => {
    expect(fnBody('switchCourseAllocationTx')).toContain('onConflictDoNothing');
  });

  it('the canonical (all-courses -> unscoped) check counts ENROLLED + WITHDRAWN courses', () => {
    const body = fnBody('canonicaliseAllocationScopeTx');
    expect(body).toContain('listMemberCourseIds(');
    expect(body).not.toContain('listEnrolledCourseIds(');
  });

  it('the service passes enrolled+withdrawn ids when it narrows a tutor', () => {
    const svc = read('apps/api/src/services/organization/learner-courses.ts');
    expect(svc).toContain('listMemberCourseIds(learnerId, orgId, tx)');
    expect(svc.match(/enrolledCourseIds: memberCourseIds/g)?.length).toBe(2);
  });
});
