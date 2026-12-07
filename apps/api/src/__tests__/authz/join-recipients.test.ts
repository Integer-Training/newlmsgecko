import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// "Learner joined" emails carry the learner's name + email → recipients are the course ADMINs plus the tutors
// ALLOCATED to that learner, never the whole course team.

vi.mock('@cio/db/queries/allocation', () => ({ listTutorsForLearner: vi.fn() }));
vi.mock('@cio/db/queries/course/people', () => ({ getCourseAdminTeachers: vi.fn() }));

import { listTutorsForLearner } from '@cio/db/queries/allocation';
import { getCourseAdminTeachers } from '@cio/db/queries/course/people';
import { getStudentJoinedRecipientEmails } from '@api/services/course/join-recipients';

describe('getStudentJoinedRecipientEmails', () => {
  beforeEach(() => {
    vi.mocked(getCourseAdminTeachers).mockResolvedValue([{ email: 'admin@x.com' }] as never);
    vi.mocked(listTutorsForLearner).mockResolvedValue([{ email: 'tutor@x.com' }, { email: 'admin@x.com' }] as never);
  });

  it('admins + allocated tutors, de-duplicated', async () => {
    expect(await getStudentJoinedRecipientEmails('c-1', 'l-1')).toEqual(['admin@x.com', 'tutor@x.com']);
    expect(listTutorsForLearner).toHaveBeenCalledWith('l-1', 'c-1');
  });

  it('no learner profile yet (email-only add) → admins only', async () => {
    expect(await getStudentJoinedRecipientEmails('c-1', null)).toEqual(['admin@x.com']);
  });

  it('the enrolment services no longer mail the whole course team', () => {
    for (const f of ['services/course/invite.ts', 'services/course/people.ts']) {
      const s = readFileSync(resolve(__dirname, '../../', f), 'utf8');
      expect(s).not.toContain('getCourseTeachers');
      expect(s).toContain('getStudentJoinedRecipientEmails');
    }
  });

  // Intent (unchanged): by the time a "learner joined" email is built, the tutor allocation must already exist, so the
  // email can reach that tutor. Since manage-courses, create-learner delegates to the learner-courses service, which
  // enrols + allocates in ONE transaction and only sends emails AFTER the commit.
  it('createLearner enrols + allocates in one transaction; join emails are built only after the commit', () => {
    const read = (f: string) => readFileSync(resolve(__dirname, '../../', f), 'utf8').replace(/\r\n/g, '\n');
    const mgmt = read('services/organization/management.ts');
    const svc = read('services/organization/learner-courses.ts');

    // createLearner no longer enrols/allocates itself - it goes through the shared service (validation first).
    const create = mgmt.slice(mgmt.indexOf('export async function createLearner'));
    expect(create).toContain('enrolNewLearner(');
    expect(create).not.toContain('addCourseMember(');
    expect(create).not.toContain('createTutorAllocation(');
    expect(create.indexOf('validateNewLearnerEnrolments(')).toBeLessThan(create.indexOf('createOrgUser('));

    // applyInTx (run by applyLearnerCourses / enrolNewLearner inside runInTransaction): enrol and allocate together ...
    const apply = svc.slice(
      svc.indexOf('function applyLearnerCourses'),
      svc.indexOf('async function sendEnrolmentEmails')
    );
    expect(svc.slice(svc.indexOf('function applyLearnerCourses'), svc.indexOf('async function applyInTx'))).toContain(
      'runInTransaction('
    );
    expect(apply.indexOf('insertStudentMembershipTx(')).toBeGreaterThan(-1);
    expect(apply.indexOf('setTutorScopeForLearnerTx(')).toBeGreaterThan(-1);
    // ... and no email is built inside it.
    expect(apply).not.toContain('sendEnrolmentEmails');
    expect(apply).not.toContain('getStudentJoinedRecipientEmails');

    // The emails (and their recipient lookup, which reads the committed allocation) run only in afterCommit, which
    // setLearnerCourses calls strictly after the transaction function has returned.
    const set = svc.slice(svc.indexOf('export async function setLearnerCourses'));
    expect(set.indexOf('await applyLearnerCourses(')).toBeGreaterThan(-1);
    expect(set.indexOf('await applyLearnerCourses(')).toBeLessThan(set.indexOf('await afterCommit('));
    const emails = svc.slice(
      svc.indexOf('async function sendEnrolmentEmails'),
      svc.indexOf('async function afterCommit')
    );
    expect(emails).toContain('getStudentJoinedRecipientEmails(courseId, learnerId)');
  });
});
