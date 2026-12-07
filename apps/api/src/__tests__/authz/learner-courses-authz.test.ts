import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Actor } from '@cio/db/actor';
import type { AuthSession } from '@api/types/auth';

// Manage-courses — the ADMIN ROUTES (routes/organization/management.ts). The REAL router is mounted with a fixture
// Actor and the services mocked, so a non-2xx can come only from the guard chain / validators / error mapping:
//   GET  /organization/management/learners/:memberId/courses
//   PUT  /organization/management/learners/:memberId/courses
//   POST /organization/management/courses/:courseId/team
//   POST /organization/management/learners        (multi-course create)
//   GET  /organization/management/options         (teamTutorIds)
// Admin 200; Manager / Tutor / Learner 403; anonymous 401; service 404 / 409 / 400 pass straight through.
// The service logic itself (scope rules, withdraw, audit, side effects) is learner-courses-service.test.ts.

// The router imports its validators through a 3-level @cio/utils subpath that the vite resolver cannot load (the
// documented quirk — see learner-data-lock.test.ts); serve the REAL schemas from source so validation is exercised.
vi.mock(
  '@cio/utils/validation/coursework/allocation',
  async () => await import('../../../../../packages/utils/src/validation/coursework/allocation')
);
vi.mock('@api/services/organization/learner-courses', () => ({
  getLearnerCourses: vi.fn(async () => ({ version: 'v1', learner: {}, courses: [], assignable: [] })),
  setLearnerCourses: vi.fn(async () => ({ version: 'v2', learner: {}, courses: [], assignable: [] })),
  addTutorToCourseTeam: vi.fn(async () => ({ courseId: 'c', added: true, teamTutors: [] }))
}));
vi.mock('@api/services/organization/management', () => ({
  createAdmin: vi.fn(),
  createLearner: vi.fn(async () => ({ userId: 'u-new', name: 'New Learner', temporaryPassword: 'x' })),
  createTutor: vi.fn(),
  getAdminManagement: vi.fn(),
  getLearnerManagement: vi.fn(),
  getOrgSummary: vi.fn(),
  getTutorCourses: vi.fn(),
  getTutorManagement: vi.fn(),
  listAssignableCourses: vi.fn(),
  setTutorCourses: vi.fn(),
  startImpersonation: vi.fn()
}));
vi.mock('@api/services/organization/users', () => ({ resetUserPassword: vi.fn() }));
vi.mock('@api/services/progression/progression', () => ({ getOrgProgression: vi.fn(), getProgressionDetail: vi.fn() }));
vi.mock('@cio/db/queries/onboarding', () => ({
  listPublishedCoursesForOrg: vi.fn(async () => [{ courseId: 'c1', title: 'Course One' }])
}));
vi.mock('@cio/db/queries/allocation', () => ({
  listCourseTeamTutors: vi.fn(
    async () =>
      new Map([
        [
          'c1',
          [
            { courseId: 'c1', tutorId: 't-active', status: 'ACTIVE' },
            { courseId: 'c1', tutorId: 't-off', status: 'DEACTIVATED' }
          ]
        ]
      ])
  )
}));
vi.mock('@cio/db/queries/comms', () => ({ listOrgTutors: vi.fn(async () => []) }));

import { managementRouter } from '@api/routes/organization/management';
import { addTutorToCourseTeam, getLearnerCourses, setLearnerCourses } from '@api/services/organization/learner-courses';
import { createLearner } from '@api/services/organization/management';
import { AppError, ErrorCodes } from '@api/utils/errors';

const ORG = 'org-1';
const mk = (userId: string, role: string): Actor =>
  ({ authenticated: true, userId, role, status: 'ACTIVE', orgId: ORG }) as Actor;
const ACTORS: Record<string, Actor> = {
  anon: { authenticated: false, reason: 'anonymous' } as Actor,
  learner: mk('u-learner', 'LEARNER'),
  tutor: mk('u-tutor', 'TUTOR'),
  manager: mk('u-manager', 'MANAGER'),
  admin: mk('u-admin', 'ADMIN')
};

const app = new Hono<AuthSession>()
  .use('*', async (c, next) => {
    c.set('actor', ACTORS[c.req.header('x-test-actor') ?? 'anon'] ?? ACTORS.anon);
    await next();
  })
  .route('/organization/management', managementRouter as unknown as Hono);

const req = (method: string, path: string, actor: string, body?: unknown) =>
  app.request(`/organization/management${path}`, {
    method,
    headers: { 'x-test-actor': actor, 'content-type': 'application/json', 'cio-org-id': ORG },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });

const UUID_C1 = '11111111-1111-4111-8111-111111111111';
const UUID_C2 = '22222222-2222-4222-8222-222222222222';
const UUID_T1 = '33333333-3333-4333-8333-333333333333';
const UUID_T2 = '44444444-4444-4444-8444-444444444444';

const PUT_BODY = {
  version: 'abc123',
  courses: [
    { courseId: UUID_C1, tutorId: UUID_T1 },
    { courseId: UUID_C2, tutorId: UUID_T2 }
  ]
};

const ROUTES: Array<{ method: string; path: string; body?: unknown }> = [
  { method: 'GET', path: '/learners/10/courses' },
  { method: 'PUT', path: '/learners/10/courses', body: PUT_BODY },
  { method: 'POST', path: `/courses/${UUID_C1}/team`, body: { tutorId: UUID_T1 } }
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // handleError logs every mapped error
});

describe('manage-courses routes — ADMIN only', () => {
  for (const { method, path, body } of ROUTES) {
    it(`${method} ${path}: Manager / Tutor / Learner → 403, anonymous → 401`, async () => {
      expect((await req(method, path, 'manager', body)).status).toBe(403);
      expect((await req(method, path, 'tutor', body)).status).toBe(403);
      expect((await req(method, path, 'learner', body)).status).toBe(403);
      expect((await req(method, path, 'anon', body)).status).toBe(401);
    });

    it(`${method} ${path}: Admin → 200`, async () => {
      const res = await req(method, path, 'admin', body);
      expect(res.status).toBe(200);
      expect((await res.json()).success).toBe(true);
    });
  }

  it('a refused caller never reaches the service', async () => {
    for (const { method, path, body } of ROUTES) {
      for (const who of ['manager', 'tutor', 'learner', 'anon']) await req(method, path, who, body);
    }
    expect(getLearnerCourses).not.toHaveBeenCalled();
    expect(setLearnerCourses).not.toHaveBeenCalled();
    expect(addTutorToCourseTeam).not.toHaveBeenCalled();
  });

  it('the service receives the admin actor, the numeric member id and the parsed body', async () => {
    await req('GET', '/learners/10/courses', 'admin');
    expect(getLearnerCourses).toHaveBeenCalledWith(ACTORS.admin, 10);
    await req('PUT', '/learners/10/courses', 'admin', PUT_BODY);
    expect(setLearnerCourses).toHaveBeenCalledWith(ACTORS.admin, 10, PUT_BODY);
    await req('POST', `/courses/${UUID_C1}/team`, 'admin', { tutorId: UUID_T1 });
    expect(addTutorToCourseTeam).toHaveBeenCalledWith(ACTORS.admin, UUID_C1, UUID_T1);
  });
});

describe('service errors map straight onto the response', () => {
  it('cross-org / unknown learner → 404', async () => {
    vi.mocked(getLearnerCourses).mockRejectedValueOnce(new AppError('Learner not found', ErrorCodes.NOT_FOUND, 404));
    expect((await req('GET', '/learners/99/courses', 'admin')).status).toBe(404);
    vi.mocked(setLearnerCourses).mockRejectedValueOnce(new AppError('Learner not found', ErrorCodes.NOT_FOUND, 404));
    expect((await req('PUT', '/learners/99/courses', 'admin', PUT_BODY)).status).toBe(404);
  });

  it('cross-org course on the team endpoint → 404', async () => {
    vi.mocked(addTutorToCourseTeam).mockRejectedValueOnce(new AppError('Course not found', ErrorCodes.NOT_FOUND, 404));
    expect((await req('POST', `/courses/${UUID_C1}/team`, 'admin', { tutorId: UUID_T1 })).status).toBe(404);
  });

  it('a stale version → 409 with the refresh message', async () => {
    vi.mocked(setLearnerCourses).mockRejectedValueOnce(
      new AppError('This learner was changed by someone else — refresh and try again', ErrorCodes.CONFLICT, 409)
    );
    const res = await req('PUT', '/learners/10/courses', 'admin', PUT_BODY);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/refresh/i);
  });

  it('tutor not on team / inactive tutor / draft course (service 400) → 400 with the specific message and field', async () => {
    vi.mocked(setLearnerCourses).mockRejectedValueOnce(
      new AppError(
        'That tutor is not on the team for “C” — add them to the course first',
        ErrorCodes.VALIDATION_ERROR,
        400,
        'tutorId'
      )
    );
    const res = await req('PUT', '/learners/10/courses', 'admin', PUT_BODY);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ field: 'tutorId' });
  });

  it('an unexpected 500 is genericised (no internal detail leaks to the client)', async () => {
    vi.mocked(setLearnerCourses).mockRejectedValueOnce(new Error('connection to db-prod-7 refused'));
    const res = await req('PUT', '/learners/10/courses', 'admin', PUT_BODY);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('db-prod-7');
  });
});

describe('request validation → 400 (before the service)', () => {
  const bad: Array<[string, string, string, unknown]> = [
    ['non-numeric member id', 'GET', '/learners/abc/courses', undefined],
    ['zero member id', 'GET', '/learners/0/courses', undefined],
    ['PUT without a version', 'PUT', '/learners/10/courses', { courses: [] }],
    [
      'PUT with a non-uuid course id',
      'PUT',
      '/learners/10/courses',
      { version: 'v', courses: [{ courseId: 'nope', tutorId: UUID_T1 }] }
    ],
    [
      'PUT with a duplicate course',
      'PUT',
      '/learners/10/courses',
      {
        version: 'v',
        courses: [
          { courseId: UUID_C1, tutorId: UUID_T1 },
          { courseId: UUID_C1, tutorId: UUID_T2 }
        ]
      }
    ],
    [
      'PUT with a course but no tutor',
      'PUT',
      '/learners/10/courses',
      { version: 'v', courses: [{ courseId: UUID_C1 }] }
    ],
    [
      'PUT with more than 50 courses',
      'PUT',
      '/learners/10/courses',
      {
        version: 'v',
        courses: Array.from({ length: 51 }, (_, i) => ({
          courseId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          tutorId: UUID_T1
        }))
      }
    ],
    ['team add with a non-uuid course id', 'POST', '/courses/not-a-uuid/team', { tutorId: UUID_T1 }],
    ['team add with no tutor', 'POST', `/courses/${UUID_C1}/team`, {}],
    ['team add with a non-uuid tutor', 'POST', `/courses/${UUID_C1}/team`, { tutorId: 'x' }]
  ];
  for (const [label, method, path, body] of bad) {
    it(`${label} → 400`, async () => {
      expect((await req(method, path, 'admin', body)).status).toBe(400);
      expect(setLearnerCourses).not.toHaveBeenCalled();
      expect(addTutorToCourseTeam).not.toHaveBeenCalled();
    });
  }

  it('PUT with an EMPTY course list is valid (removing the last course is allowed)', async () => {
    expect((await req('PUT', '/learners/10/courses', 'admin', { version: 'v', courses: [] })).status).toBe(200);
  });

  it('PUT with exactly 50 courses is valid', async () => {
    const courses = Array.from({ length: 50 }, (_, i) => ({
      courseId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      tutorId: UUID_T1
    }));
    expect((await req('PUT', '/learners/10/courses', 'admin', { version: 'v', courses })).status).toBe(200);
  });
});

describe('POST /learners — multi-course create (and the legacy single pair)', () => {
  const person = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.test' };

  it('non-admins → 403, anonymous → 401', async () => {
    const body = { ...person, enrolments: [{ courseId: UUID_C1, tutorId: UUID_T1 }] };
    for (const who of ['manager', 'tutor', 'learner'])
      expect((await req('POST', '/learners', who, body)).status).toBe(403);
    expect((await req('POST', '/learners', 'anon', body)).status).toBe(401);
    expect(createLearner).not.toHaveBeenCalled();
  });

  it('an enrolments list (two courses, two tutors) → 201 and the list reaches the service intact', async () => {
    const body = {
      ...person,
      enrolments: [
        { courseId: UUID_C1, tutorId: UUID_T1 },
        { courseId: UUID_C2, tutorId: UUID_T2 }
      ]
    };
    expect((await req('POST', '/learners', 'admin', body)).status).toBe(201);
    expect(createLearner).toHaveBeenCalledWith(ACTORS.admin, expect.objectContaining({ enrolments: body.enrolments }));
  });

  it('the legacy single courseId + tutorId still works', async () => {
    expect((await req('POST', '/learners', 'admin', { ...person, courseId: UUID_C1, tutorId: UUID_T1 })).status).toBe(
      201
    );
  });

  it('neither form → 400; an empty list → 400; 21 courses → 400; the same course twice → 400', async () => {
    expect((await req('POST', '/learners', 'admin', person)).status).toBe(400);
    expect((await req('POST', '/learners', 'admin', { ...person, enrolments: [] })).status).toBe(400);
    const many = Array.from({ length: 21 }, (_, i) => ({
      courseId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      tutorId: UUID_T1
    }));
    expect((await req('POST', '/learners', 'admin', { ...person, enrolments: many })).status).toBe(400);
    const dup = [
      { courseId: UUID_C1, tutorId: UUID_T1 },
      { courseId: UUID_C1, tutorId: UUID_T2 }
    ];
    expect((await req('POST', '/learners', 'admin', { ...person, enrolments: dup })).status).toBe(400);
    expect(createLearner).not.toHaveBeenCalled();
  });

  it('a course with no tutor in the list → 400', async () => {
    expect((await req('POST', '/learners', 'admin', { ...person, enrolments: [{ courseId: UUID_C1 }] })).status).toBe(
      400
    );
  });
});

describe('GET /options — each course carries its ACTIVE team tutor ids', () => {
  it('a deactivated team tutor is not offered', async () => {
    const res = await req('GET', '/options', 'admin');
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.courses[0].teamTutorIds).toEqual(['t-active']);
  });

  it('admin only', async () => {
    expect((await req('GET', '/options', 'manager')).status).toBe(403);
    expect((await req('GET', '/options', 'tutor')).status).toBe(403);
  });
});
