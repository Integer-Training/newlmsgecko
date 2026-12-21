import {
  type AnyPgColumn,
  bigint,
  boolean,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar
} from 'drizzle-orm/pg-core';

import type { AnswerData } from '@cio/question-types';
import { COURSE_TYPE_VALUES } from '@cio/utils/constants/course-type';
import { sql } from 'drizzle-orm';

export const courseType = pgEnum('COURSE_TYPE', [...COURSE_TYPE_VALUES]);
export const locale = pgEnum('LOCALE', ['en', 'hi', 'fr', 'pt', 'de', 'vi', 'ru', 'es', 'pl', 'da']);
export const plan = pgEnum('PLAN', ['EARLY_ADOPTER', 'ENTERPRISE', 'BASIC']);
// PearlLMS Phase 1: account status. Deactivated users are denied at the actor resolver.
export const memberStatus = pgEnum('member_status', ['ACTIVE', 'DEACTIVATED']);
export const courseImportSourceType = pgEnum('COURSE_IMPORT_SOURCE_TYPE', ['prompt', 'pdf', 'course']);
export const courseImportDraftStatus = pgEnum('COURSE_IMPORT_DRAFT_STATUS', ['DRAFT', 'PUBLISHED', 'ARCHIVED']);
export const organizationApiKeyType = pgEnum('ORGANIZATION_API_KEY_TYPE', ['mcp', 'api', 'zapier']);
export const automationUsageCategory = pgEnum('AUTOMATION_USAGE_CATEGORY', ['read', 'write', 'publish']);
export const aiAgentRunStatus = pgEnum('AI_AGENT_RUN_STATUS', [
  'queued',
  'running',
  'waiting_for_input',
  'paused',
  'completed',
  'failed',
  'canceled'
]);
export const widgetStatus = pgEnum('WIDGET_STATUS', ['DRAFT', 'PUBLISHED', 'ARCHIVED']);
export const widgetLayoutType = pgEnum('WIDGET_LAYOUT_TYPE', [
  'card_grid',
  'tag_filter',
  'carousel',
  'primary_course',
  'compact_list',
  'editorial_spotlight',
  'category_shelf'
]);
export const widgetSelectionMode = pgEnum('WIDGET_SELECTION_MODE', ['manual', 'published']);
export const courseInviteEventType = pgEnum('COURSE_INVITE_EVENT_TYPE', [
  'CREATED',
  'REVOKED',
  'PREVIEWED',
  'ACCEPTED',
  'EMAIL_SENT',
  'EMAIL_FAILED',
  'ABUSE_BLOCKED'
]);
export const organizationInviteEventType = pgEnum('ORGANIZATION_INVITE_EVENT_TYPE', [
  'CREATED',
  'REVOKED',
  'PREVIEWED',
  'ACCEPTED',
  'EMAIL_SENT',
  'EMAIL_FAILED',
  'ABUSE_BLOCKED'
]);
export const organizationInviteType = pgEnum('ORGANIZATION_INVITE_TYPE', ['EMAIL', 'LINK']);

export const user = pgTable('user', {
  id: uuid()
    .default(sql`gen_random_uuid()`)
    .primaryKey()
    .notNull(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
  role: text('role'),
  banned: boolean('banned').default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires'),
  isAnonymous: boolean('is_anonymous')
});

export const ssoProvider = pgTable('sso_provider', {
  id: uuid()
    .default(sql`gen_random_uuid()`)
    .primaryKey()
    .notNull(),
  issuer: text('issuer').notNull(),
  oidcConfig: text('oidc_config'),
  samlConfig: text('saml_config'),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  providerId: text('provider_id').notNull().unique(),
  organizationId: text('organization_id'),
  domain: text('domain').notNull()
});

export const session = pgTable(
  'session',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    impersonatedBy: text('impersonated_by')
  },
  (table) => [
    // Phase B: last-seen / deleteSessionsByUserId / FK cascade, and the expiry purge. NOT session.updated_at
    // (the heartbeat rewrites it constantly; indexing it would disable HOT updates).
    index('idx_session_user_id').on(table.userId),
    index('idx_session_expires_at').on(table.expiresAt)
  ]
);

export const account = pgTable(
  'account',
  {
    id: uuid('id')
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull()
  },
  (table) => [
    // Phase B: better-auth sign-in / password change / user delete look accounts up by user.
    index('idx_account_user_id').on(table.userId)
  ]
);

export const verification = pgTable(
  'verification',
  {
    id: uuid('id')
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull()
  },
  (table) => [
    // Phase B: token lookup by identifier, and the expired-verification purge.
    index('idx_verification_identifier').on(table.identifier),
    index('idx_verification_expires_at').on(table.expiresAt)
  ]
);

export const analyticsLoginEvents = pgTable(
  'analytics_login_events',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    userId: uuid('user_id').notNull(),
    loggedInAt: timestamp('logged_in_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    loggedInDate: date('logged_in_date')
      .default(sql`CURRENT_DATE`)
      .notNull()
  },
  (table) => [
    index('idx_analytics_login_events_logged_in_at').using(
      'btree',
      table.loggedInAt.asc().nullsLast().op('timestamptz_ops')
    ),
    index('idx_analytics_login_events_user_id').using('btree', table.userId.asc().nullsLast().op('uuid_ops')),
    index('idx_analytics_login_events_logged_in_date').using(
      'btree',
      table.loggedInDate.asc().nullsLast().op('date_ops')
    ),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [user.id],
      name: 'analytics_login_events_user_id_fkey'
    }),
    unique('analytics_login_events_user_id_date_unique').on(table.userId, table.loggedInDate)
  ]
);

export const analyticsPageEvent = pgTable(
  'analytics_page_event',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    orgId: uuid('org_id'),
    sessionId: text('session_id').notNull(),
    userId: uuid('user_id'),
    eventType: text('event_type').notNull(),
    courseId: uuid('course_id'),
    path: text('path'),
    referrerHost: text('referrer_host'),
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    country: varchar('country', { length: 2 }),
    deviceType: varchar('device_type', { length: 16 }),
    locale: varchar('locale', { length: 8 }),
    props: jsonb().default({}).notNull()
  },
  (table) => [
    index('idx_ape_org_occurred').on(table.orgId, table.occurredAt),
    index('idx_ape_course_occurred').on(table.courseId, table.occurredAt),
    index('idx_ape_session').on(table.sessionId),
    index('idx_ape_event_type').on(table.eventType),
    index('idx_ape_user').on(table.userId)
  ]
);

export const analyticsOrgDaily = pgTable(
  'analytics_org_daily',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    orgId: uuid('org_id').notNull(),
    date: date('date').notNull(),
    landingViews: integer('landing_views').default(0).notNull(),
    uniqueVisitors: integer('unique_visitors').default(0).notNull(),
    coursePageViews: integer('course_page_views').default(0).notNull(),
    enrollments: integer('enrollments').default(0).notNull(),
    completions: integer('completions').default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    unique('analytics_org_daily_org_date_unique').on(table.orgId, table.date),
    index('idx_aod_org_date').on(table.orgId, table.date)
  ]
);

export const analyticsCourseDaily = pgTable(
  'analytics_course_daily',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    courseId: uuid('course_id').notNull(),
    orgId: uuid('org_id').notNull(),
    date: date('date').notNull(),
    views: integer('views').default(0).notNull(),
    uniqueVisitors: integer('unique_visitors').default(0).notNull(),
    enrollments: integer('enrollments').default(0).notNull(),
    completions: integer('completions').default(0).notNull(),
    avgTimeToEnrollSeconds: integer('avg_time_to_enroll_seconds'),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    unique('analytics_course_daily_course_date_unique').on(table.courseId, table.date),
    index('idx_acd_org_date').on(table.orgId, table.date),
    index('idx_acd_course_date').on(table.courseId, table.date)
  ]
);

export const analyticsCountryDaily = pgTable(
  'analytics_country_daily',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    orgId: uuid('org_id').notNull(),
    date: date('date').notNull(),
    country: varchar('country', { length: 2 }).notNull(),
    views: integer('views').default(0).notNull(),
    enrollments: integer('enrollments').default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    unique('analytics_country_daily_org_date_country_unique').on(table.orgId, table.date, table.country),
    index('idx_acntd_org_date').on(table.orgId, table.date)
  ]
);

export const courseSection = pgTable(
  'course_section',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    title: varchar(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    order: bigint({ mode: 'number' }).default(sql`'0'`),
    courseId: uuid('course_id').references(() => course.id, {
      onDelete: 'cascade',
      onUpdate: 'cascade'
    })
  },
  (table) => [
    // Phase B: every course/outline load and the course->section cascade delete.
    index('idx_course_section_course_id').on(table.courseId)
  ]
);

export const group = pgTable(
  'group',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    name: varchar().notNull(),
    description: text(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    organizationId: uuid('organization_id')
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'group_organization_id_fkey'
    }),
    index('idx_group_organization_id').on(table.organizationId)
  ]
);

export const groupAttendance = pgTable(
  'group_attendance',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'group_attendance_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    courseId: uuid('course_id'),
    studentId: uuid('student_id'),
    isPresent: boolean('is_present').default(false),
    lessonId: uuid('lesson_id').notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'group_attendance_course_id_fkey'
    }),
    foreignKey({
      columns: [table.studentId],
      foreignColumns: [groupmember.id],
      name: 'group_attendance_student_id_fkey'
    })
  ]
);

export const currency = pgTable('currency', {
  // You can use { mode: "bigint" } if numbers are exceeding js number limitations
  id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
    name: 'currency_id_seq',
    startWith: 1,
    increment: 1,
    minValue: 1,
    cache: 1
  }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
  name: varchar()
});

export const appsPollOption = pgTable(
  'apps_poll_option',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'apps_poll_option_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }),
    pollId: uuid('poll_id'),
    label: varchar()
  },
  (table) => [
    foreignKey({
      columns: [table.pollId],
      foreignColumns: [appsPoll.id],
      name: 'apps_poll_option_poll_id_fkey'
    })
  ]
);

export const profile = pgTable(
  'profile',
  {
    id: uuid().primaryKey().notNull(),
    fullname: text().notNull(),
    username: text().notNull(),
    avatarUrl: text('avatar_url'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    email: varchar(),
    canAddCourse: boolean('can_add_course').default(true),
    role: varchar(),
    goal: varchar(),
    source: varchar(),
    metadata: json(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    telegramChatId: bigint('telegram_chat_id', { mode: 'number' }),
    isEmailVerified: boolean('is_email_verified').default(false),
    verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'string' }),
    locale: locale().default('en'),
    isRestricted: boolean('is_restricted').default(false).notNull(),
    // PearlLMS Phase 1: account status. DEACTIVATED is denied at the actor resolver.
    status: memberStatus('status').default('ACTIVE').notNull(),
    settings: jsonb().default({}).$type<Record<string, unknown>>()
  },
  (table) => [
    foreignKey({
      columns: [table.id],
      foreignColumns: [user.id],
      name: 'profile_id_fkey'
    }),
    unique('profile_username_key').on(table.username),
    unique('profile_email_key').on(table.email),
    index('idx_profile_id').on(table.id),
    index('idx_profile_email').on(table.email)
  ]
);

export const option = pgTable(
  'option',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'option_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    label: varchar().notNull(),
    isCorrect: boolean('is_correct').default(false).notNull(),
    settings: jsonb().default({}),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    questionId: bigint('question_id', { mode: 'number' }).notNull(),
    value: uuid().default(sql`gen_random_uuid()`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.questionId],
      foreignColumns: [question.id],
      name: 'option_question_id_fkey'
    }).onDelete('cascade')
  ]
);

export const quizPlay = pgTable(
  'quiz_play',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'play_quiz_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    quizId: uuid('quiz_id'),
    players: json().default([]),
    started: boolean().default(false),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    currentQuestionId: bigint({ mode: 'number' }).default(sql`'0'`),
    showCurrentQuestionAnswer: boolean().default(false),
    isLastQuestion: boolean(),
    step: text().default('CONNECT_TO_PLAY'),
    studentStep: text().default('PIN_SETUP'),
    pin: text()
  },
  (table) => [
    foreignKey({
      columns: [table.quizId],
      foreignColumns: [quiz.id],
      name: 'quiz_play_quiz_id_fkey'
    }),
    unique('quiz_play_pin_key').on(table.pin)
  ]
);

export const organizationContacts = pgTable(
  'organization_contacts',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'organization_contacts_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    email: text(),
    phone: text(),
    name: text(),
    message: text(),
    organizationId: uuid('organization_id')
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'organization_contacts_organization_id_fkey'
    })
  ]
);

export const lessonComment = pgTable(
  'lesson_comment',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'lesson_comment_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    lessonId: uuid('lesson_id'),
    groupmemberId: uuid('groupmember_id'),
    comment: text()
  },
  (table) => [
    foreignKey({
      columns: [table.groupmemberId],
      foreignColumns: [groupmember.id],
      name: 'lesson_comment_groupmember_id_fkey'
    }),
    foreignKey({
      columns: [table.lessonId],
      foreignColumns: [lesson.id],
      name: 'lesson_comment_lesson_id_fkey'
    }).onDelete('cascade')
  ]
);

export const quiz = pgTable(
  'quiz',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    title: text(),
    questions: json(),
    timelimit: varchar().default('10s'),
    theme: varchar().default('standard'),
    organizationId: uuid('organization_id').notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'quiz_organization_id_fkey'
    })
  ]
);

export const submission = pgTable(
  'submission',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    reviewerId: bigint('reviewer_id', { mode: 'number' }),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    statusId: bigint('status_id', { mode: 'number' }).default(sql`'1'`),
    gradingState: varchar('grading_state').default('queued').notNull(),
    overallStatus: varchar('overall_status').default('manual_required').notNull(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    total: bigint({ mode: 'number' }).default(sql`'0'`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    exerciseId: uuid('exercise_id').notNull(),
    submittedBy: uuid('submitted_by'),
    courseId: uuid('course_id'),
    feedback: text()
  },
  (table) => [
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'submission_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.exerciseId],
      foreignColumns: [exercise.id],
      name: 'submission_exercise_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.statusId],
      foreignColumns: [submissionstatus.id],
      name: 'submission_status_id_fkey'
    }),
    foreignKey({
      columns: [table.submittedBy],
      foreignColumns: [groupmember.id],
      name: 'submission_submitted_by_fkey'
    })
  ]
);

export const submissionstatus = pgTable(
  'submissionstatus',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'submission_status_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    label: varchar().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow()
  },
  () => []
);

export const course = pgTable(
  'course',
  {
    title: varchar().notNull(),
    description: varchar().notNull(),
    overview: varchar().default('Welcome to this amazing course 🚀 '),
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    groupId: uuid('group_id'),
    isTemplate: boolean('is_template').default(true),
    logo: text().default('').notNull(),
    slug: varchar(),
    metadata: jsonb().default({ goals: '', description: '', requirements: '' }).notNull().$type<{
      requirements?: string;
      description?: string;
      goals?: string;
      videoUrl?: string;
      showDiscount?: boolean;
      discount?: number;
      paymentLink?: string;
      reward?: {
        show: boolean;
        description?: string;
      };
      instructor?: {
        name: string;
        role: string;
        coursesNo?: number;
        description: string;
        imgUrl: string;
      };
      certificate?: {
        templateUrl: string;
      };
      reviews?: {
        id: number;
        hide: boolean;
        name: string;
        avatar_url: string;
        rating: number;
        created_at: number;
        description: string;
      }[];
      skills?: string[];
      tools?: string[];
      lessonTabsOrder?: {
        id: 1 | 2 | 3 | 4;
        name: string;
      }[];
      grading?: boolean;
      lessonDownload?: boolean;
      allowNewStudent?: boolean;
      /** Teacher-authored HTML sent in the welcome email after a student enrolls. */
      welcomeEmailMessage?: string | null;
      /** IANA timezone for this course's live sessions (display + scheduling). */
      sessionTimezone?: string | null;
      sectionDisplay?: Record<string, boolean>;
      isContentGroupingEnabled?: boolean;
      /** `free` = all unlocked content is accessible; `sequential` = prior items must be complete. */
      progressionMode?: 'free' | 'sequential';
      /** Per-course AI tutor override; missing fields inherit from org defaults. */
      aiTutor?: {
        inheritFromOrg?: boolean;
        enabled?: boolean;
        persona?: 'friendly' | 'formal' | 'encouraging' | 'socratic' | 'custom';
        customPersona?: string;
        responseLength?: 'short' | 'medium' | 'long';
        welcomeMessage?: string;
        disclaimerFooter?: string;
        thingsToSay?: string;
        thingsNotToSay?: string;
        forbiddenTopics?: string[];
        groundingScope?: 'lesson' | 'course' | 'workspace';
        requireCitations?: boolean;
        assessmentMode?: 'direct_answer' | 'hint_only' | 'block_during_exercise';
        revealSolutionsAfterAttempts?: number;
        codePolicy?: 'allowed' | 'hints_only' | 'forbidden';
        blockOffTopic?: boolean;
        profanityFilter?: boolean;
        escalation?: { enabled?: boolean; email?: string };
      };
    }>(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    cost: bigint({ mode: 'number' }).default(sql`'0'`),
    currency: varchar().default('USD').notNull(),
    bannerImage: text('banner_image'),
    isPublished: boolean('is_published').default(false),
    // PearlLMS Phase 4 — per-course sequential unlock. Default OFF (courses stay fully open unless an
    // Admin turns it on in the authoring UI). Gating (docs/UNLOCK-MODEL.md) is computed live from this
    // flag + the config exempt list + the Phase-3 passed-helper; there is no stored per-unit lock state.
    sequentialUnlock: boolean('sequential_unlock').default(false).notNull(),
    certificate: jsonb().default({}).$type<{
      isDownloadable?: boolean;
      /** @deprecated Use `design.templateId`. Legacy 6-theme id; mapped on read via LEGACY_THEME_MAP. */
      theme?: string;
      /** Atelier-era certificate design. Source of truth for new courses. */
      design?: {
        templateId: 'classique' | 'brutalist' | 'noir' | 'poster' | 'minimal';
        accentColor: string;
        subtitle?: string;
        descriptionOverride?: string;
        signatories: [
          { name: string; role: string; enabled?: boolean; signatureUrl?: string },
          { name: string; role: string; enabled?: boolean; signatureUrl?: string }
        ];
        idFormat?: string;
      };
      deadline?: string | null;
      threshold?: number;
      requiredExerciseId?: string | null;
      exerciseMinScorePercent?: number | null;
      emailMessage?: string | null;
    }>(),
    compliance: jsonb().$type<{
      retakeIntervalMonths: number;
      gracePeriodDays?: number;
      reminderDaysBefore?: number[];
      isMandatory?: boolean;
      framework?: 'HIPAA' | 'OSHA' | 'SOX' | 'GDPR' | 'PCI_DSS' | 'FERPA' | 'ISO' | 'CUSTOM' | null;
      maxRetakeAttempts?: number | null;
      passingScore?: number;
    }>(),
    status: text().default('ACTIVE').notNull(),
    type: courseType().default('SELF_PACED'),
    callout: jsonb().$type<{
      title: string;
      description: string;
      buttonLabel: string;
      buttonUrl: string;
      animation?: 'waves' | 'dotted' | 'none';
    } | null>()
  },
  (table) => [
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [group.id],
      name: 'course_group_id_fkey'
    }),
    unique('course_slug_key').on(table.slug),
    index('idx_course_group_id').on(table.groupId)
  ]
);

export const courseCompletionRecord = pgTable(
  'course_completion_record',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    courseId: uuid('course_id').notNull(),
    groupMemberId: uuid('group_member_id').notNull(),
    profileId: uuid('profile_id').notNull(),
    cycleNumber: integer('cycle_number').default(1).notNull(),
    status: varchar().default('not_started').notNull(),
    dueDate: timestamp('due_date', { withTimezone: true, mode: 'string' }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    validUntil: timestamp('valid_until', { withTimezone: true, mode: 'string' }),
    expiredAt: timestamp('expired_at', { withTimezone: true, mode: 'string' }),
    score: integer(),
    attempts: integer().default(0),
    timeSpentMinutes: integer('time_spent_minutes').default(0),
    waivedBy: uuid('waived_by'),
    waiverReason: text('waiver_reason'),
    waiverExpiresAt: timestamp('waiver_expires_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'course_completion_record_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.groupMemberId],
      foreignColumns: [groupmember.id],
      name: 'course_completion_record_group_member_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'course_completion_record_profile_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.waivedBy],
      foreignColumns: [profile.id],
      name: 'course_completion_record_waived_by_fkey'
    }).onDelete('set null'),
    unique('course_completion_record_course_profile_cycle_key').on(table.courseId, table.profileId, table.cycleNumber),
    index('idx_course_completion_record_course_id').on(table.courseId),
    index('idx_course_completion_record_profile_id').on(table.profileId),
    index('idx_course_completion_record_status').on(table.status),
    index('idx_course_completion_record_due_date').on(table.dueDate),
    index('idx_course_completion_record_valid_until').on(table.validUntil)
  ]
);

export const courseCompletionNotificationEvent = pgTable(
  'course_completion_notification_event',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    courseCompletionRecordId: uuid('course_completion_record_id').notNull(),
    channel: varchar().notNull(),
    eventType: varchar('event_type').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.courseCompletionRecordId],
      foreignColumns: [courseCompletionRecord.id],
      name: 'course_completion_notification_event_record_id_fkey'
    }).onDelete('cascade'),
    unique('course_completion_notification_event_record_channel_type_key').on(
      table.courseCompletionRecordId,
      table.channel,
      table.eventType
    )
  ]
);

export const courseCertificateIssue = pgTable(
  'course_certificate_issue',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    courseId: uuid('course_id').notNull(),
    profileId: uuid('profile_id').notNull(),
    courseCompletionRecordId: uuid('course_completion_record_id').notNull(),
    cycleNumber: integer('cycle_number').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    status: varchar().default('valid').notNull(),
    fileUrl: text('file_url')
  },
  (table) => [
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'course_certificate_issue_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'course_certificate_issue_profile_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseCompletionRecordId],
      foreignColumns: [courseCompletionRecord.id],
      name: 'course_certificate_issue_record_id_fkey'
    }).onDelete('cascade'),
    unique('course_certificate_issue_record_id_key').on(table.courseCompletionRecordId),
    index('idx_course_certificate_issue_course_id').on(table.courseId),
    index('idx_course_certificate_issue_profile_id').on(table.profileId),
    index('idx_course_certificate_issue_status').on(table.status)
  ]
);

export const appsPoll = pgTable(
  'apps_poll',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    question: text(),
    authorId: uuid(),
    isPublic: boolean(),
    status: varchar().default('draft'),
    expiration: timestamp({ withTimezone: true, mode: 'string' }),
    courseId: uuid()
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [groupmember.id],
      name: 'apps_poll_authorId_fkey'
    }),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'apps_poll_courseId_fkey'
    })
  ]
);

export const videoTranscripts = pgTable('video_transcripts', {
  // You can use { mode: "bigint" } if numbers are exceeding js number limitations
  id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
    name: 'video_transcripts_id_seq',
    startWith: 1,
    increment: 1,
    minValue: 1,
    cache: 1
  }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  museSvid: text('muse_svid'),
  transcript: text(),
  downloaded: boolean().default(false),
  link: text()
});

export const organizationEmaillist = pgTable(
  'organization_emaillist',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'organization_emaillist_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    email: text(),
    organizationId: uuid('organization_id')
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'organization_emaillist_organization_id_fkey'
    })
  ]
);

export const lesson = pgTable(
  'lesson',
  {
    note: varchar(),
    videoUrl: varchar('video_url'),
    slideUrl: varchar('slide_url'),
    courseId: uuid('course_id').notNull(),
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    title: varchar().notNull(),
    public: boolean().default(false),
    lessonAt: timestamp('lesson_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    teacherId: uuid('teacher_id'),
    isComplete: boolean('is_complete').default(false),
    callUrl: text('call_url'),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    order: bigint({ mode: 'number' }),
    isUnlocked: boolean('is_unlocked').default(true),
    completionPolicy: varchar('completion_policy').default('manual').notNull(),
    videoWatchThreshold: integer('video_watch_threshold').default(95),
    videos: jsonb().default([]).$type<
      {
        type: 'youtube' | 'generic' | 'upload' | 'google_drive';
        link: string;
        key?: string;
        assetId?: string;
        watchEnforced?: boolean;
        /** Display name; stored on add/upload. Fallback: derive from key or type. */
        fileName?: string;
        metadata?: {
          svid?: string;
          title?: string;
          description?: string;
          thumbnailUrl?: string;
          duration?: number;
          aspectRatio?: string;
          createdAt?: string;
        };
      }[]
    >(),
    documents: jsonb().default([]).$type<
      {
        type: string;
        name: string;
        link: string;
        size?: number;
        key: string;
        assetId?: string;
        // Admin-controlled per-file download toggle (default OFF). Governs the download affordance for
        // learners/tutors; jsonb, so no migration needed.
        downloadable?: boolean;
        // PearlLMS Phase 8 (assessments) — jsonb, so no migration needed. `kind` absent or 'resource'
        // = a read-only material (existing behaviour). The three assessment kinds turn the file into a
        // brief the learner downloads, answers, and uploads against (keyed by this document's `key`).
        kind?: 'resource' | 'workbook' | 'casestudy' | 'assignment';
        // Assessment-only config. dueAt = optional ISO deadline (drives due-soon/overdue queues);
        // allowDrafts = whether learners may submit drafts for feedback before the final (default true).
        dueAt?: string;
        allowDrafts?: boolean;
      }[]
    >(),
    // PearlLMS Phase 2 Step 4: labeled external links attached to the unit (a distinct material kind
    // from files — plain metadata, no stored object; rendered to enrolled learners on the gated read).
    links: jsonb('links').default([]).$type<{ label: string; url: string }[]>(),
    sectionId: uuid('section_id').references(() => courseSection.id, {
      onDelete: 'cascade',
      onUpdate: 'cascade'
    }),
    slug: varchar(),
    // PearlLMS Phase 2: optional unit/session type label. Plain nullable varchar — allowed values
    // come from the UNIT_TYPES config (@cio/utils/constants), enforced at the validation layer, not
    // a Postgres enum. Phase 4 reads exemptions against these; Phase 2 only stores the label.
    unitType: varchar('unit_type'),
    // PearlLMS — an OPTIONAL unit: non-gating (never blocks the next unit) AND excluded from required
    // progress / % complete. Like an exempt unit type, but an explicit author toggle independent of type.
    isOptional: boolean('is_optional').default(false).notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'lesson_course_id_fkey'
    }),
    foreignKey({
      columns: [table.teacherId],
      foreignColumns: [profile.id],
      name: 'lesson_teacher_id_fkey'
    }),
    index('idx_lesson_course_slug').on(table.courseId, table.slug),
    // Phase B: section -> lesson joins and the section cascade delete.
    index('idx_lesson_section_id').on(table.sectionId)
  ]
);

export const asset = pgTable(
  'assets',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    kind: varchar().default('video').notNull(),
    provider: varchar().default('upload').notNull(),
    storageProvider: varchar('storage_provider').default('s3').notNull(),
    storageKey: text('storage_key'),
    hlsManifestKey: text('hls_manifest_key'),
    hlsAudioKey: text('hls_audio_key'),
    sourceUrl: text('source_url'),
    mimeType: text('mime_type'),
    byteSize: bigint('byte_size', { mode: 'number' }),
    checksum: text(),
    title: text(),
    description: text(),
    thumbnailUrl: text('thumbnail_url'),
    thumbnailCandidates: text('thumbnail_candidates')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    durationSeconds: integer('duration_seconds'),
    aspectRatio: text('aspect_ratio'),
    isExternal: boolean('is_external').default(false).notNull(),
    status: varchar().default('active').notNull(),
    metadata: jsonb().default({}),
    createdByProfileId: uuid('created_by_profile_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'assets_organization_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'assets_created_by_profile_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('set null'),
    index('idx_assets_organization_id').on(table.organizationId),
    index('idx_assets_organization_status').on(table.organizationId, table.status),
    index('idx_assets_organization_kind_status').on(table.organizationId, table.kind, table.status),
    index('idx_assets_organization_created_at').on(table.organizationId, table.createdAt),
    index('idx_assets_organization_byte_size').on(table.organizationId, table.byteSize),
    unique('assets_org_provider_storage_key_unique').on(table.organizationId, table.provider, table.storageKey)
  ]
);

export const assetUsage = pgTable(
  'asset_usages',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    targetType: varchar('target_type').notNull(),
    targetId: text('target_id').notNull(),
    slotType: varchar('slot_type').default('lesson_video').notNull(),
    slotKey: text('slot_key'),
    position: integer(),
    createdByProfileId: uuid('created_by_profile_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'asset_usages_organization_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.assetId],
      foreignColumns: [asset.id],
      name: 'asset_usages_asset_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'asset_usages_created_by_profile_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('set null'),
    index('idx_asset_usages_org_id').on(table.organizationId),
    index('idx_asset_usages_asset_id').on(table.assetId),
    index('idx_asset_usages_target').on(table.targetType, table.targetId),
    unique('asset_usages_asset_target_slot_unique').on(
      table.assetId,
      table.targetType,
      table.targetId,
      table.slotType,
      table.slotKey
    )
  ]
);

export const appsPollSubmission = pgTable(
  'apps_poll_submission',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'apps_poll_submision_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    pollOptionId: bigint('poll_option_id', { mode: 'number' }),
    selectedById: uuid('selected_by_id'),
    pollId: uuid('poll_id')
  },
  (table) => [
    foreignKey({
      columns: [table.pollId],
      foreignColumns: [appsPoll.id],
      name: 'apps_poll_submission_poll_id_fkey'
    }),
    foreignKey({
      columns: [table.pollOptionId],
      foreignColumns: [appsPollOption.id],
      name: 'apps_poll_submission_poll_option_id_fkey'
    }),
    foreignKey({
      columns: [table.selectedById],
      foreignColumns: [groupmember.id],
      name: 'apps_poll_submission_selected_by_id_fkey'
    })
  ]
);

export const exercise = pgTable(
  'exercise',
  {
    title: varchar().notNull(),
    description: varchar(),
    lessonId: uuid('lesson_id'),
    courseId: uuid('course_id'),
    sectionId: uuid('section_id'),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    order: bigint({ mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    isUnlocked: boolean('is_unlocked').default(true),
    dueBy: timestamp('due_by', { mode: 'string' }),
    allowMultipleAttempts: boolean('allow_multiple_attempts').default(false).notNull(),
    sectionDisplayMode: varchar('section_display_mode').default('one_question'),
    completionPolicy: varchar('completion_policy').default('submitted').notNull(),
    passThreshold: integer('pass_threshold'),
    slug: varchar()
  },
  (table) => [
    foreignKey({
      columns: [table.lessonId],
      foreignColumns: [lesson.id],
      name: 'exercise_lesson_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'exercise_course_id_fkey'
    }),
    foreignKey({
      columns: [table.sectionId],
      foreignColumns: [courseSection.id],
      name: 'exercise_section_id_fkey'
    }),
    index('idx_exercise_course_slug').on(table.courseId, table.slug)
  ]
);

export const exerciseSection = pgTable(
  'exercise_section',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    exerciseId: uuid('exercise_id').notNull(),
    title: varchar().notNull().default('Untitled Section'),
    description: text(),
    order: bigint({ mode: 'number' }).notNull().default(0),
    colorTheme: varchar('color_theme').notNull().default('blue'),
    afterBehavior: jsonb('after_behavior').notNull().default({ action: 'continue' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.exerciseId],
      foreignColumns: [exercise.id],
      name: 'exercise_section_exercise_id_fkey'
    }).onDelete('cascade'),
    index('idx_exercise_section_exercise_id').on(table.exerciseId)
  ]
);

export const groupmember = pgTable(
  'groupmember',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    groupId: uuid('group_id').notNull(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    roleId: bigint('role_id', { mode: 'number' }).notNull(),
    profileId: uuid('profile_id'),
    email: varchar(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    assignedStudentId: varchar('assigned_student_id'),
    certificateEarnedAt: timestamp('certificate_earned_at', { withTimezone: true, mode: 'string' }),
    certificationEmailSentAt: timestamp('certification_email_sent_at', { withTimezone: true, mode: 'string' })
  },
  (table) => [
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [group.id],
      name: 'groupmember_group_id_fkey'
    }),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'groupmember_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [role.id],
      name: 'groupmember_role_id_fkey'
    }),
    unique('unique_entries').on(table.groupId, table.profileId, table.email),
    unique('unique_group_email').on(table.groupId, table.email),
    unique('unique_group_profile').on(table.groupId, table.profileId),
    // Phase B: "which groups is this profile in, as role X" (tutor/enrolment lookups, profile-delete FK scans)
    // and "who is in this group as role X" (per-course student lists and counts). The migration adds
    // INCLUDE (group_id) / INCLUDE (profile_id) for index-only scans; drizzle can't express INCLUDE, so the
    // key columns here match the DB and `drizzle-kit generate` stays diff-free.
    index('idx_groupmember_profile_role').on(table.profileId, table.roleId),
    index('idx_groupmember_group_role').on(table.groupId, table.roleId)
  ]
);

export const courseInvite = pgTable(
  'course_invite',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    courseId: uuid('course_id').notNull(),
    // Reserved for future invite-role expansion (defaults to student invites)
    roleId: bigint('role_id', { mode: 'number' })
      .default(sql`'3'`)
      .notNull(),
    tokenHash: text('token_hash').notNull(),
    createdByProfileId: uuid('created_by_profile_id').notNull(),
    revokedByProfileId: uuid('revoked_by_profile_id'),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    maxUses: integer('max_uses').default(1).notNull(),
    usedCount: integer('used_count').default(0).notNull(),
    isRevoked: boolean('is_revoked').default(false).notNull(),
    allowedEmails: text('allowed_emails').array(),
    allowedDomains: text('allowed_domains').array(),
    metadata: jsonb().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'string' })
  },
  (table) => [
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'course_invite_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'course_invite_created_by_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.revokedByProfileId],
      foreignColumns: [profile.id],
      name: 'course_invite_revoked_by_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [role.id],
      name: 'course_invite_role_id_fkey'
    }),
    unique('course_invite_token_hash_key').on(table.tokenHash),
    index('idx_course_invite_course_id').on(table.courseId),
    index('idx_course_invite_expires_at').on(table.expiresAt),
    index('idx_course_invite_created_by').on(table.createdByProfileId),
    index('idx_course_invite_revoked_by').on(table.revokedByProfileId)
  ]
);

export const courseInviteAudit = pgTable(
  'course_invite_audit',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    inviteId: uuid('invite_id').notNull(),
    courseId: uuid('course_id').notNull(),
    eventType: courseInviteEventType('event_type').notNull(),
    actorProfileId: uuid('actor_profile_id'),
    targetEmail: varchar('target_email'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    metadata: jsonb().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.inviteId],
      foreignColumns: [courseInvite.id],
      name: 'course_invite_audit_invite_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'course_invite_audit_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.actorProfileId],
      foreignColumns: [profile.id],
      name: 'course_invite_audit_actor_profile_id_fkey'
    }),
    index('idx_course_invite_audit_invite_id').on(table.inviteId),
    index('idx_course_invite_audit_course_id').on(table.courseId),
    index('idx_course_invite_audit_event_type').on(table.eventType),
    index('idx_course_invite_audit_created_at').on(table.createdAt)
  ]
);

export const organizationInvite = pgTable(
  'organization_invite',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    // Role assigned when invite is accepted (e.g ADMIN, TUTOR)
    roleId: bigint('role_id', { mode: 'number' }).notNull(),
    type: organizationInviteType('type').default('EMAIL').notNull(),
    email: text(),
    tokenHash: text('token_hash').notNull(),
    createdByProfileId: uuid('created_by_profile_id').notNull(),
    acceptedByProfileId: uuid('accepted_by_profile_id'),
    acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'string' }),
    revokedByProfileId: uuid('revoked_by_profile_id'),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    isRevoked: boolean('is_revoked').default(false).notNull(),
    metadata: jsonb().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'organization_invite_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [role.id],
      name: 'organization_invite_role_id_fkey'
    }),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'organization_invite_created_by_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.acceptedByProfileId],
      foreignColumns: [profile.id],
      name: 'organization_invite_accepted_by_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.revokedByProfileId],
      foreignColumns: [profile.id],
      name: 'organization_invite_revoked_by_profile_id_fkey'
    }),
    unique('organization_invite_token_hash_key').on(table.tokenHash),
    index('idx_organization_invite_organization_id').on(table.organizationId),
    index('idx_organization_invite_email_org').on(table.email, table.organizationId),
    index('idx_organization_invite_expires_at').on(table.expiresAt),
    index('idx_organization_invite_created_by').on(table.createdByProfileId),
    index('idx_organization_invite_accepted_by').on(table.acceptedByProfileId),
    index('idx_organization_invite_revoked_by').on(table.revokedByProfileId)
  ]
);

export const organizationInviteAudit = pgTable(
  'organization_invite_audit',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    inviteId: uuid('invite_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    eventType: organizationInviteEventType('event_type').notNull(),
    actorProfileId: uuid('actor_profile_id'),
    targetEmail: varchar('target_email'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    metadata: jsonb().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.inviteId],
      foreignColumns: [organizationInvite.id],
      name: 'organization_invite_audit_invite_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'organization_invite_audit_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.actorProfileId],
      foreignColumns: [profile.id],
      name: 'organization_invite_audit_actor_profile_id_fkey'
    }),
    index('idx_organization_invite_audit_invite_id').on(table.inviteId),
    index('idx_organization_invite_audit_org_id').on(table.organizationId),
    index('idx_organization_invite_audit_event_type').on(table.eventType),
    index('idx_organization_invite_audit_created_at').on(table.createdAt)
  ]
);

export const lessonVideoProgress = pgTable(
  'lesson_video_progress',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    lessonId: uuid('lesson_id').notNull(),
    profileId: uuid('profile_id').notNull(),
    assetId: text('asset_id').notNull(),
    durationSeconds: integer('duration_seconds'),
    watchedSeconds: integer('watched_seconds').default(0).notNull(),
    furthestSeconds: integer('furthest_seconds').default(0).notNull(),
    lastPositionSeconds: integer('last_position_seconds').default(0).notNull(),
    isComplete: boolean('is_complete').default(false).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.lessonId],
      foreignColumns: [lesson.id],
      name: 'lesson_video_progress_lesson_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'lesson_video_progress_profile_id_fkey'
    }),
    unique('lesson_video_progress_lesson_profile_asset_unique').on(table.lessonId, table.profileId, table.assetId)
  ]
);

export const lessonCompletion = pgTable(
  'lesson_completion',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'lesson_completion_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    lessonId: uuid('lesson_id'),
    profileId: uuid('profile_id'),
    isComplete: boolean('is_complete').default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.lessonId],
      foreignColumns: [lesson.id],
      name: 'lesson_completion_lesson_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'lesson_completion_profile_id_fkey'
    }),
    unique('unique_lesson_profile').on(table.lessonId, table.profileId)
  ]
);

export const communityAnswer = pgTable(
  'community_answer',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    questionId: bigint('question_id', { mode: 'number' }),
    body: varchar(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    authorId: bigint('author_id', { mode: 'number' }),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    votes: bigint({ mode: 'number' }),
    authorProfileId: uuid('author_profile_id')
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [organizationmember.id],
      name: 'community_answer_author_id_fkey'
    }),
    foreignKey({
      columns: [table.authorProfileId],
      foreignColumns: [profile.id],
      name: 'community_answer_author_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.questionId],
      foreignColumns: [communityQuestion.id],
      name: 'community_answer_question_id_fkey'
    })
  ]
);

export const communityQuestion = pgTable(
  'community_question',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'community_question_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    title: varchar(),
    body: text(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    authorId: bigint('author_id', { mode: 'number' }),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    votes: bigint({ mode: 'number' }).default(sql`'0'`),
    organizationId: uuid('organization_id'),
    slug: text(),
    authorProfileId: uuid('author_profile_id'),
    courseId: uuid('course_id').notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [organizationmember.id],
      name: 'community_question_author_id_fkey'
    }),
    foreignKey({
      columns: [table.authorProfileId],
      foreignColumns: [profile.id],
      name: 'community_question_author_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'community_question_course_id_fkey'
    }),
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'community_question_organization_id_fkey'
    })
  ]
);

export const courseNewsfeed = pgTable(
  'course_newsfeed',
  {
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    authorId: uuid('author_id'),
    content: text(),
    id: uuid().defaultRandom().primaryKey().notNull(),
    courseId: uuid('course_id'),
    reaction: jsonb()
      .default({ clap: [], smile: [], thumbsup: [], thumbsdown: [] })
      .$type<{ clap: string[]; smile: string[]; thumbsup: string[]; thumbsdown: string[] }>(),
    isPinned: boolean('is_pinned').default(false).notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [groupmember.id],
      name: 'course_newsfeed_author_id_fkey'
    }),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'course_newsfeed_course_id_fkey'
    })
  ]
);

export const courseNewsfeedComment = pgTable(
  'course_newsfeed_comment',
  {
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    authorId: uuid('author_id'),
    content: text(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'course_newsfeed_comment_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    courseNewsfeedId: uuid('course_newsfeed_id'),
    parentId: bigint('parent_id', { mode: 'number' }),
    replyToCommentId: bigint('reply_to_comment_id', { mode: 'number' })
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [groupmember.id],
      name: 'course_newsfeed_comment_author_id_fkey'
    }),
    foreignKey({
      columns: [table.courseNewsfeedId],
      foreignColumns: [courseNewsfeed.id],
      name: 'course_newsfeed_comment_course_newsfeed_id_fkey'
    }),
    foreignKey({
      columns: [table.parentId],
      foreignColumns: [table.id],
      name: 'course_newsfeed_comment_parent_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.replyToCommentId],
      foreignColumns: [table.id],
      name: 'course_newsfeed_comment_reply_to_comment_id_fkey'
    }).onDelete('set null'),
    index('course_newsfeed_comment_parent_id_idx').on(table.parentId)
  ]
);

export const testTenant = pgTable('test_tenant', {
  id: serial().primaryKey().notNull(),
  details: text()
});

export const organizationPlan = pgTable(
  'organization_plan',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'organization_plan_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    activatedAt: timestamp('activated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    orgId: uuid('org_id'),
    planName: plan('plan_name'),
    isActive: boolean('is_active'),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true, mode: 'string' }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    payload: jsonb(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    triggeredBy: bigint('triggered_by', { mode: 'number' }),
    provider: text().default('lmz'),
    subscriptionId: text('subscription_id')
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [organization.id],
      name: 'organization_plan_org_id_fkey'
    }),
    foreignKey({
      columns: [table.triggeredBy],
      foreignColumns: [organizationmember.id],
      name: 'organization_plan_triggered_by_fkey'
    }),
    unique('organization_plan_subscription_id_key').on(table.subscriptionId),
    index('idx_organization_plan_org_id').on(table.orgId)
  ]
);

export const lessonLanguage = pgTable(
  'lesson_language',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'lesson_language_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    content: text(),
    lessonId: uuid('lesson_id').defaultRandom(),
    locale: locale().default('en')
  },
  (table) => [
    foreignKey({
      columns: [table.lessonId],
      foreignColumns: [lesson.id],
      name: 'public_lesson_language_lesson_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade')
  ]
);

export const lessonLanguageHistory = pgTable(
  'lesson_language_history',
  {
    id: serial().primaryKey().notNull(),
    lessonLanguageId: integer('lesson_language_id'),
    oldContent: text('old_content'),
    newContent: text('new_content'),
    timestamp: timestamp({ mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.lessonLanguageId],
      foreignColumns: [lessonLanguage.id],
      name: 'public_lesson_language_history_lesson_language_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade')
  ]
);

export const organizationmember = pgTable(
  'organizationmember',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'organizationmember_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    organizationId: uuid('organization_id').notNull(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    roleId: bigint('role_id', { mode: 'number' }).notNull(),
    profileId: uuid('profile_id'),
    email: text(),
    verified: boolean().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'organizationmember_organization_id_fkey'
    }),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'organizationmember_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [role.id],
      name: 'organizationmember_role_id_fkey'
    }),
    index('idx_organizationmember_profile_id').on(table.profileId),
    index('idx_organizationmember_organization_id').on(table.organizationId),
    index('idx_organizationmember_profile_org').on(table.profileId, table.organizationId),
    uniqueIndex('organizationmember_org_profile_unique')
      .on(table.organizationId, table.profileId)
      .where(sql`${table.profileId} IS NOT NULL`),
    uniqueIndex('organizationmember_org_email_unique')
      .on(table.organizationId, table.email)
      .where(sql`${table.email} IS NOT NULL`)
  ]
);

export const organizationmemberEmailNotifications = pgTable(
  'organizationmember_email_notifications',
  {
    organizationMemberId: bigint('organization_member_id', { mode: 'number' }).primaryKey().notNull(),
    newStudent: boolean('new_student').default(true).notNull(),
    newSubmission: boolean('new_submission').default(true).notNull(),
    gradingResult: boolean('grading_result').default(true).notNull(),
    newsfeed: boolean('newsfeed').default(true).notNull(),
    quizAssigned: boolean('quiz_assigned').default(true).notNull(),
    cohortReminder: boolean('cohort_reminder').default(true).notNull(),
    session: boolean('session').default(true).notNull(),
    courseCompletion: boolean('course_completion').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationMemberId],
      foreignColumns: [organizationmember.id],
      name: 'organizationmember_email_notifications_organization_member_id_fkey'
    }).onDelete('cascade')
  ]
);

export const question = pgTable(
  'question',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'question_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    questionTypeId: bigint('question_type_id', { mode: 'number' }).notNull(),
    title: varchar().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    exerciseId: uuid('exercise_id').notNull(),
    exerciseSectionId: uuid('exercise_section_id'),
    name: uuid().default(sql`gen_random_uuid()`),
    points: doublePrecision(),
    settings: jsonb().default({}),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    order: bigint({ mode: 'number' })
  },
  (table) => [
    foreignKey({
      columns: [table.exerciseId],
      foreignColumns: [exercise.id],
      name: 'question_exercise_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.exerciseSectionId],
      foreignColumns: [exerciseSection.id],
      name: 'question_exercise_section_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.questionTypeId],
      foreignColumns: [questionType.id],
      name: 'question_question_type_id_fkey'
    })
  ]
);

export const questionAnswer = pgTable(
  'question_answer',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'question_answer_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    answerData: jsonb('answer_data').$type<AnswerData | null>(),
    /** @deprecated Use answer_data instead. Kept for backwards compatibility. */
    answers: varchar().array(),
    /** @deprecated Use answer_data instead. Kept for backwards compatibility. */
    openAnswer: text('open_answer'),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    questionId: bigint('question_id', { mode: 'number' }).notNull(),
    groupMemberId: uuid('group_member_id').notNull(),
    submissionId: uuid('submission_id'),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    point: bigint({ mode: 'number' }).default(sql`'0'`)
  },
  (table) => [
    foreignKey({
      columns: [table.groupMemberId],
      foreignColumns: [groupmember.id],
      name: 'question_answer_group_member_id_fkey'
    }),
    foreignKey({
      columns: [table.questionId],
      foreignColumns: [question.id],
      name: 'question_answer_question_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.submissionId],
      foreignColumns: [submission.id],
      name: 'question_answer_submission_id_fkey'
    }).onDelete('cascade')
  ]
);

/**
 * Exercise question kinds (`typename` matches `@cio/question-types` keys). Expected ids:
 * 1 RADIO, 2 CHECKBOX, 3 TEXTAREA, 4 TRUE_FALSE, 5 SHORT_ANSWER, 6 NUMERIC, 7 FILL_BLANK,
 * 8 FILE_UPLOAD, 9 ORDERING, 10 LINK, 11 WORD_BANK, 12 STAR, 13 VIDEO_RECORDING, 14 THUMBS.
 * Disabled (no DB row): 15 MATCHING, 16 HOTSPOT.
 */
export const questionType = pgTable(
  'question_type',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'question_type_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    label: varchar().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    typename: varchar()
  },
  () => []
);

export const role = pgTable(
  'role',
  {
    type: varchar().notNull(),
    description: varchar(),
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'role_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow()
  },
  () => []
);

export const waitinglist = pgTable(
  'waitinglist',
  {
    // You can use { mode: "bigint" } if numbers are exceeding js number limitations
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'waitinglist_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    email: varchar().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow()
  },
  (table) => [unique('constraint_name').on(table.email)]
);

export const organization = pgTable(
  'organization',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    name: varchar().notNull(),
    siteName: text(),
    avatarUrl: text('avatar_url'),
    settings: jsonb().default({}).$type<{
      signup?: {
        inviteOnly?: boolean;
      };
      internalEnrollmentOnly?: boolean;
      studentLimitNotified?: {
        half?: boolean;
        reached?: boolean;
      };
      emailNotifications?: {
        newStudent?: boolean;
        newSubmission?: boolean;
        gradingResult?: boolean;
        newsfeed?: boolean;
        quizAssigned?: boolean;
        cohortReminder?: boolean;
        session?: boolean;
        enrollmentWelcome?: boolean;
        courseCompletion?: boolean;
      };
    }>(),
    landingpage: jsonb().default({}).$type<{
      header?: {
        title: string;
        titleHighlight: string;
        subtitle: string;
        action: {
          label: string;
          link: string;
          redirect: boolean;
        };
        banner: {
          video: string;
          image: string;
          type: string;
          show: boolean;
        };
        background: {
          image: string;
          show: boolean;
        };
        show: boolean;
      };
      aboutUs?: {
        title: string;
        content: string;
        imageUrl: string;
        show: boolean;
      };
      courses?: {
        title: string;
        titleHighlight: string;
        subtitle: string;
        show: boolean;
      };
      faq?: {
        title: string;
        questions: Array<{
          id: number;
          title: string;
          content: string;
        }>;
        show: boolean;
      };
      contact?: {
        title: string;
        titleHighlight: string;
        subtitle: string;
        address: string;
        phone: string;
        email: string;
        show: boolean;
      };
      mailinglist?: {
        title: string;
        subtitle: string;
        buttonLabel: string;
        show: boolean;
      };
      customLinks?: {
        show: boolean;
        links: Array<{
          id: number;
          label: string;
          url: string;
          openInNewTab: boolean;
        }>;
      };
      /** Legacy social URLs-only footer block */
      footer?:
        | {
            facebook?: string;
            instagram?: string;
            twitter?: string;
            linkedin?: string;
            show?: boolean;
          }
        | {
            brand: {
              tagline?: string;
              copyright?: string;
              socials: Array<{ platform: string; href: string }>;
            };
            columns: Array<{
              id: string;
              heading: string;
              links: Array<{ label: string; href: string }>;
              cta?: { label: string; href: string };
            }>;
            bottom?: {
              text?: string;
              links: Array<{ label: string; href: string }>;
            };
          };
      /** Current landing JSON shape (stored alongside legacy keys above) */
      theme?: string;
      hero?: Record<string, unknown>;
      navItems?: Array<{ label: string; href: string }>;
      footerLinks?: Array<{ label: string; href: string }>;
      footerText?: string;
      embed?: Record<string, unknown>;
      callout?: Record<string, unknown>;
      links?: Record<string, unknown>;
    }>(),
    theme: text().default('blue'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    customization: json()
      .default({
        apps: { poll: true, comments: true },
        course: { grading: true, newsfeed: true },
        dashboard: { exercise: true, community: true, bannerText: '', bannerImage: '' }
      })
      .$type<{
        dashboard: {
          community: boolean;
          exercise: boolean;
          bannerImage: string;
          bannerText: string;
        };
        course: {
          newsfeed: boolean;
          grading: boolean;
        };
        apps: {
          poll: boolean;
          comments: boolean;
        };
      }>()
      .notNull(),
    isRestricted: boolean('is_restricted').default(false).notNull(),
    customCode: text(),
    customDomain: text(),
    favicon: text(),
    isCustomDomainVerified: boolean().default(false),
    disableSignup: boolean('disable_signup').default(false),
    disableSignupMessage: text('disable_signup_message'),
    disableEmailPassword: boolean('disable_email_password').default(false),
    disableGoogleAuth: boolean('disable_google_auth').default(false),
    parentOrganizationId: uuid('parent_organization_id'),
    readOnlyUntil: timestamp('read_only_until', { withTimezone: true, mode: 'string' }),
    aiTutorSettings: jsonb('ai_tutor_settings')
      .default({
        enabled: true,
        persona: 'encouraging',
        customPersona: '',
        responseLength: 'medium',
        welcomeMessage: '',
        disclaimerFooter: 'I am an AI tutor, not your instructor.',
        thingsToSay: '',
        thingsNotToSay: '',
        forbiddenTopics: [],
        groundingScope: 'course',
        requireCitations: true,
        assessmentMode: 'hint_only',
        revealSolutionsAfterAttempts: 3,
        codePolicy: 'hints_only',
        blockOffTopic: true,
        profanityFilter: true,
        escalation: { enabled: false, email: '' }
      })
      .$type<{
        enabled: boolean;
        persona: 'friendly' | 'formal' | 'encouraging' | 'socratic' | 'custom';
        customPersona: string;
        responseLength: 'short' | 'medium' | 'long';
        welcomeMessage: string;
        disclaimerFooter: string;
        thingsToSay: string;
        thingsNotToSay: string;
        forbiddenTopics: string[];
        groundingScope: 'lesson' | 'course' | 'workspace';
        requireCitations: boolean;
        assessmentMode: 'direct_answer' | 'hint_only' | 'block_during_exercise';
        revealSolutionsAfterAttempts: number;
        codePolicy: 'allowed' | 'hints_only' | 'forbidden';
        blockOffTopic: boolean;
        profanityFilter: boolean;
        escalation: { enabled: boolean; email: string };
      }>()
      .notNull()
  },
  (table) => [
    unique('organization_siteName_key').on(table.siteName),
    unique('organization_customDomain_key').on(table.customDomain),
    foreignKey({
      columns: [table.parentOrganizationId],
      foreignColumns: [table.id],
      name: 'organization_parent_organization_id_fkey'
    }).onDelete('set null'),
    index('idx_organization_parent_id').on(table.parentOrganizationId)
  ]
);

export const tagGroup = pgTable(
  'tag_group',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    name: varchar().notNull(),
    slug: text().notNull(),
    description: text(),
    order: integer().default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'tag_group_organization_id_fkey'
    }).onDelete('cascade'),
    index('idx_tag_group_organization_id').on(table.organizationId),
    unique('tag_group_org_slug_key').on(table.organizationId, table.slug)
  ]
);

export const tag = pgTable(
  'tag',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    groupId: uuid('group_id').notNull(),
    name: varchar().notNull(),
    slug: text().notNull(),
    description: text(),
    color: varchar().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'tag_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [tagGroup.id],
      name: 'tag_group_id_fkey'
    }).onDelete('cascade'),
    index('idx_tag_organization_id').on(table.organizationId),
    index('idx_tag_group_id').on(table.groupId),
    unique('tag_org_slug_key').on(table.organizationId, table.slug)
  ]
);

export const tagAssignment = pgTable(
  'tag_assignment',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    tagId: uuid('tag_id').notNull(),
    courseId: uuid('course_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.tagId],
      foreignColumns: [tag.id],
      name: 'tag_assignment_tag_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'tag_assignment_course_id_fkey'
    }).onDelete('cascade'),
    index('idx_tag_assignment_tag_id').on(table.tagId),
    index('idx_tag_assignment_course_id').on(table.courseId),
    unique('tag_assignment_tag_course_key').on(table.tagId, table.courseId)
  ]
);

export const widget = pgTable(
  'widget',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    name: varchar({ length: 120 }).notNull(),
    status: widgetStatus('status').default('DRAFT').notNull(),
    layoutType: widgetLayoutType('layout_type').default('card_grid').notNull(),
    selectionMode: widgetSelectionMode('selection_mode').default('manual').notNull(),
    publicKey: varchar('public_key', { length: 64 }).notNull(),
    config: jsonb('config')
      .default(sql`'{}'::jsonb`)
      .notNull(),
    hasUnpublishedChanges: boolean('has_unpublished_changes').default(false).notNull(),
    latestPublishedVersionId: uuid('latest_published_version_id'),
    createdByUserId: uuid('created_by_user_id').notNull(),
    updatedByUserId: uuid('updated_by_user_id'),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'widget_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdByUserId],
      foreignColumns: [user.id],
      name: 'widget_created_by_user_id_fkey'
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.updatedByUserId],
      foreignColumns: [user.id],
      name: 'widget_updated_by_user_id_fkey'
    }).onDelete('set null'),
    index('idx_widget_organization_id').on(table.organizationId),
    index('idx_widget_status').on(table.status),
    unique('widget_public_key_key').on(table.publicKey)
  ]
);

export const widgetCourse = pgTable(
  'widget_course',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    widgetId: uuid('widget_id').notNull(),
    courseId: uuid('course_id').notNull(),
    order: integer().default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.widgetId],
      foreignColumns: [widget.id],
      name: 'widget_course_widget_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'widget_course_course_id_fkey'
    }).onDelete('cascade'),
    index('idx_widget_course_widget_id').on(table.widgetId),
    index('idx_widget_course_course_id').on(table.courseId),
    unique('widget_course_widget_course_key').on(table.widgetId, table.courseId)
  ]
);

export const widgetVersion = pgTable(
  'widget_version',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    widgetId: uuid('widget_id').notNull(),
    version: integer().notNull(),
    configSnapshot: jsonb('config_snapshot')
      .default(sql`'{}'::jsonb`)
      .notNull(),
    payloadSnapshot: jsonb('payload_snapshot')
      .default(sql`'{}'::jsonb`)
      .notNull(),
    runtimeManifest: jsonb('runtime_manifest')
      .default(sql`'{}'::jsonb`)
      .notNull(),
    rolledBackFromVersionId: uuid('rolled_back_from_version_id'),
    publishedByUserId: uuid('published_by_user_id').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.widgetId],
      foreignColumns: [widget.id],
      name: 'widget_version_widget_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.publishedByUserId],
      foreignColumns: [user.id],
      name: 'widget_version_published_by_user_id_fkey'
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.rolledBackFromVersionId],
      foreignColumns: [table.id],
      name: 'widget_version_rolled_back_from_version_id_fkey'
    }).onDelete('set null'),
    index('idx_widget_version_widget_id').on(table.widgetId),
    unique('widget_version_widget_version_key').on(table.widgetId, table.version)
  ]
);

export const dashOrgStats = pgView('dash_org_stats', {
  orgId: uuid('org_id'),
  // You can use { mode: "bigint" } if numbers are exceeding js number limitations
  noOfCourses: bigint('no_of_courses', { mode: 'number' }),
  // You can use { mode: "bigint" } if numbers are exceeding js number limitations
  enrolledStudents: bigint('enrolled_students', { mode: 'number' })
}).as(
  sql`SELECT gp.organization_id AS org_id, count(DISTINCT course.id) AS no_of_courses, count(DISTINCT gm.profile_id) AS enrolled_students FROM course JOIN "group" gp ON gp.id = course.group_id LEFT JOIN groupmember gm ON gm.group_id = gp.id AND gm.role_id = 3 WHERE course.status = 'ACTIVE'::text GROUP BY gp.organization_id`
);

export const lessonVersions = pgView('lesson_versions', {
  oldContent: text('old_content'),
  newContent: text('new_content'),
  timestamp: timestamp({ mode: 'string' }),
  locale: locale(),
  lessonId: uuid('lesson_id')
}).as(
  sql`SELECT llh.old_content, llh.new_content, llh."timestamp", ll.locale, ll.lesson_id FROM lesson_language_history llh JOIN lesson_language ll ON ll.id = llh.lesson_language_id`
);

export const exerciseTemplate = pgTable('exercise_template', {
  id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
    name: 'exercise_template_id_seq',
    startWith: 1,
    increment: 1,
    minValue: 1,
    cache: 1
  }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  title: text(),
  description: text(),
  tag: text(),
  questionnaire: jsonb().default({}).$type<{
    questions: [
      {
        title: string;
        name: string;
        points: number;
        order: number;
        question_type: {
          id: number;
          label: string;
        };
        options: [
          {
            label: string;
            is_correct: boolean;
          },
          {
            label: string;
            is_correct: boolean;
          },
          {
            label: string;
            is_correct: boolean;
          }
        ];
      }
    ];
  }>()
});

// Organization SSO provider type (our app enum for display/categorization)
export const organizationSsoProviderType = pgEnum('SSO_PROVIDER', ['OKTA', 'GOOGLE_WORKSPACE', 'AUTH0']);

// Organization Auth Policy - stores SSO policies per org
export const organizationAuthPolicy = pgTable(
  'organization_auth_policy',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    forceSso: boolean('force_sso').default(false).notNull(),
    autoJoinSsoDomains: boolean('auto_join_sso_domains').default(false).notNull(),
    breakGlassEnabled: boolean('break_glass_enabled').default(true).notNull(),
    defaultRoleId: bigint('default_role_id', { mode: 'number' })
      .default(sql`'3'`)
      .notNull(),
    roleMapping: jsonb('role_mapping').default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.defaultRoleId],
      foreignColumns: [role.id],
      name: 'organization_auth_policy_default_role_id_fkey'
    }),
    index('idx_organization_auth_policy_org_id').on(table.organizationId)
  ]
);

// Organization SSO Config - metadata for SSO connections (Better Auth stores the actual config)
export const organizationSsoConfig = pgTable(
  'organization_sso_config',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .unique()
      .references(() => organization.id, { onDelete: 'cascade' }),
    betterAuthProviderId: text('better_auth_provider_id').notNull(),
    provider: organizationSsoProviderType().notNull(),
    displayName: text('display_name').notNull(),
    domain: text().notNull(),
    isActive: boolean('is_active').default(false).notNull(),
    createdByProfileId: uuid('created_by_profile_id')
      .notNull()
      .references(() => profile.id),
    updatedByProfileId: uuid('updated_by_profile_id').references(() => profile.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    index('idx_organization_sso_config_org_id').on(table.organizationId),
    index('idx_organization_sso_config_domain').on(table.domain),
    index('idx_organization_sso_config_provider_id').on(table.betterAuthProviderId)
  ]
);

export const organizationTokenAuth = pgTable(
  'organization_token_auth',
  {
    id: uuid('id')
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .unique()
      .references(() => organization.id, { onDelete: 'cascade' }),
    signingSecret: text('signing_secret').notNull(),
    isActive: boolean('is_active').default(false).notNull(),
    createdByProfileId: uuid('created_by_profile_id')
      .notNull()
      .references(() => profile.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [index('idx_organization_token_auth_org_id').on(table.organizationId)]
);

export const organizationApiKey = pgTable(
  'organization_api_key',
  {
    id: uuid('id')
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    createdByProfileId: uuid('created_by_profile_id')
      .notNull()
      .references(() => profile.id),
    type: organizationApiKeyType('type').notNull(),
    label: varchar('label', { length: 120 }).notNull(),
    secretPrefix: varchar('secret_prefix', { length: 32 }).notNull(),
    secretHash: text('secret_hash').notNull(),
    scopes: jsonb('scopes').default([]).notNull().$type<string[]>(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'string' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    index('idx_organization_api_key_org_id').on(table.organizationId),
    index('idx_organization_api_key_type').on(table.type),
    uniqueIndex('organization_api_key_secret_hash_unique').on(table.secretHash)
  ]
);

export const organizationAutomationUsage = pgTable(
  'organization_automation_usage',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organization.id),
    organizationApiKeyId: uuid('organization_api_key_id').references(() => organizationApiKey.id, {
      onDelete: 'set null'
    }),
    type: organizationApiKeyType('type').notNull(),
    action: varchar('action', { length: 120 }).notNull(),
    category: automationUsageCategory('category').notNull(),
    creditsConsumed: integer('credits_consumed').default(0).notNull(),
    metadata: jsonb('metadata').default({}).$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    index('idx_org_automation_usage_org_created_at').on(table.organizationId, table.createdAt),
    index('idx_org_automation_usage_key_created_at').on(table.organizationApiKeyId, table.createdAt),
    index('idx_org_automation_usage_type_created_at').on(table.type, table.createdAt)
  ]
);

export const courseImportDraft = pgTable(
  'course_import_draft',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    createdByProfileId: uuid('created_by_profile_id')
      .notNull()
      .references(() => profile.id),
    sourceType: courseImportSourceType('source_type').notNull(),
    status: courseImportDraftStatus('status').default('DRAFT').notNull(),
    title: varchar().notNull(),
    locale: locale().default('en').notNull(),
    idempotencyKey: varchar('idempotency_key'),
    summary: jsonb().default({}).notNull().$type<Record<string, unknown>>(),
    draft: jsonb().notNull().$type<Record<string, unknown>>(),
    warnings: jsonb().default([]).notNull().$type<Array<Record<string, unknown>>>(),
    sourceArtifacts: jsonb().default([]).notNull().$type<Array<Record<string, unknown>>>(),
    publishedCourseId: uuid('published_course_id').references(() => course.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull()
  },
  (table) => [
    index('idx_course_import_draft_org_id').on(table.organizationId),
    index('idx_course_import_draft_status').on(table.status),
    uniqueIndex('course_import_draft_org_idempotency_key')
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`)
  ]
);

// ─── Programs ────────────────────────────────────────────────────────────────

export const programStatus = pgEnum('PROGRAM_STATUS', ['ACTIVE', 'INACTIVE', 'ARCHIVED']);

export const program = pgTable(
  'program',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    organizationId: uuid('organization_id').notNull(),
    name: varchar().notNull(),
    description: text(),
    coverImage: text('cover_image'),
    status: programStatus().default('ACTIVE').notNull(),
    createdByProfileId: uuid('created_by_profile_id')
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'program_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'program_created_by_profile_id_fkey'
    }),
    index('idx_program_organization_id').on(table.organizationId)
  ]
);

export const programCourse = pgTable(
  'program_course',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    programId: uuid('program_id').notNull(),
    courseId: uuid('course_id').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.programId],
      foreignColumns: [program.id],
      name: 'program_course_program_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'program_course_course_id_fkey'
    }).onDelete('cascade'),
    unique('program_course_program_id_course_id_unique').on(table.programId, table.courseId),
    index('idx_program_course_program_id').on(table.programId)
  ]
);

export const programMember = pgTable(
  'program_member',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    programId: uuid('program_id').notNull(),
    profileId: uuid('profile_id'),
    roleId: integer('role_id').notNull(),
    email: text(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.programId],
      foreignColumns: [program.id],
      name: 'program_member_program_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'program_member_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [role.id],
      name: 'program_member_role_id_fkey'
    }),
    unique('program_member_program_id_profile_id_unique').on(table.programId, table.profileId),
    index('idx_program_member_program_id').on(table.programId),
    index('idx_program_member_profile_id').on(table.profileId)
  ]
);

export const programNewsfeed = pgTable(
  'program_newsfeed',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    authorId: uuid('author_id'),
    programId: uuid('program_id'),
    content: text(),
    reaction: jsonb()
      .default({ clap: [], smile: [], thumbsup: [], thumbsdown: [] })
      .$type<{ clap: string[]; smile: string[]; thumbsup: string[]; thumbsdown: string[] }>(),
    isPinned: boolean('is_pinned').default(false).notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [programMember.id],
      name: 'program_newsfeed_author_id_fkey'
    }),
    foreignKey({
      columns: [table.programId],
      foreignColumns: [program.id],
      name: 'program_newsfeed_program_id_fkey'
    }).onDelete('cascade'),
    index('idx_program_newsfeed_program_id').on(table.programId)
  ]
);

export const programNewsfeedComment = pgTable(
  'program_newsfeed_comment',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'program_newsfeed_comment_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    authorId: uuid('author_id'),
    content: text(),
    programNewsfeedId: uuid('program_newsfeed_id')
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [programMember.id],
      name: 'program_newsfeed_comment_author_id_fkey'
    }),
    foreignKey({
      columns: [table.programNewsfeedId],
      foreignColumns: [programNewsfeed.id],
      name: 'program_newsfeed_comment_program_newsfeed_id_fkey'
    }).onDelete('cascade')
  ]
);

// ─── Program Goals ────────────────────────────────────────────────────────────
//
// A team-level "is the team done" target. A small generalisation of the
// per-course `course.compliance` field: applies across multiple courses, scoped
// to a program's members, and aggregated for owner roll-ups. Per-learner status
// is materialised in `programGoalAssignment` so dashboards stay cheap.

export const programGoalType = pgEnum('PROGRAM_GOAL_TYPE', [
  'complete_all',
  'n_of_m',
  'score',
  'pass_rate',
  'readiness'
]);

export const programGoalDeadlineKind = pgEnum('PROGRAM_GOAL_DEADLINE_KIND', [
  'absolute',
  'relative_to_join',
  'recurring',
  'none'
]);

export const programGoalStatus = pgEnum('PROGRAM_GOAL_STATUS', ['active', 'archived']);

export const programGoalAssignmentStatus = pgEnum('PROGRAM_GOAL_ASSIGNMENT_STATUS', [
  'not_started',
  'in_progress',
  'completed',
  'at_risk',
  'overdue',
  'waived'
]);

export const programGoal = pgTable(
  'program_goal',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    programId: uuid('program_id').notNull(),
    title: varchar({ length: 255 }).notNull(),
    description: text(),
    type: programGoalType().notNull(),
    /** Course IDs the goal targets. JSONB so we can attach per-course config later if needed. */
    courseIds: jsonb('course_ids').$type<string[]>().default([]).notNull(),
    /** Required only for n_of_m. */
    requiredCount: integer('required_count'),
    /** Per-learner score threshold (0–100). Required for `score` and `pass_rate`. */
    scoreThreshold: integer('score_threshold'),
    /** Team-wide pass-rate threshold (0–100). Required for `pass_rate`. */
    teamPassRateThreshold: integer('team_pass_rate_threshold'),
    deadlineKind: programGoalDeadlineKind('deadline_kind').default('none').notNull(),
    /** Used when deadlineKind = 'absolute'. */
    deadlineDate: timestamp('deadline_date', { withTimezone: true, mode: 'string' }),
    /** Used when deadlineKind = 'relative_to_join'. */
    relativeDays: integer('relative_days'),
    /** Used when deadlineKind = 'recurring'. */
    recurringMonths: integer('recurring_months'),
    /** Reminder cadence (days before due). Mirrors `course.compliance.reminderDaysBefore`. */
    reminderDaysBefore: jsonb('reminder_days_before').$type<number[]>().default([7, 1]).notNull(),
    status: programGoalStatus().default('active').notNull(),
    createdByProfileId: uuid('created_by_profile_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.programId],
      foreignColumns: [program.id],
      name: 'program_goal_program_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'program_goal_created_by_profile_id_fkey'
    }).onDelete('set null'),
    index('idx_program_goal_program_id').on(table.programId),
    index('idx_program_goal_status').on(table.status)
  ]
);

export const programGoalAssignment = pgTable(
  'program_goal_assignment',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    goalId: uuid('goal_id').notNull(),
    programMemberId: uuid('program_member_id').notNull(),
    /** Resolved due date for this learner (null when goal has no deadline). */
    dueDate: timestamp('due_date', { withTimezone: true, mode: 'string' }),
    status: programGoalAssignmentStatus().default('not_started').notNull(),
    /** Cached count of completed required courses (for n_of_m / complete_all dashboards). */
    completedCount: integer('completed_count').default(0).notNull(),
    /** Cached numerator for the requirement (e.g. courses required to complete). */
    requiredCount: integer('required_count').default(0).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    lastEvaluatedAt: timestamp('last_evaluated_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.goalId],
      foreignColumns: [programGoal.id],
      name: 'program_goal_assignment_goal_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programMemberId],
      foreignColumns: [programMember.id],
      name: 'program_goal_assignment_program_member_id_fkey'
    }).onDelete('cascade'),
    unique('program_goal_assignment_goal_id_program_member_id_unique').on(table.goalId, table.programMemberId),
    index('idx_program_goal_assignment_goal_id').on(table.goalId),
    index('idx_program_goal_assignment_program_member_id').on(table.programMemberId),
    index('idx_program_goal_assignment_due_date').on(table.dueDate)
  ]
);

// ─── Cohorts (successor to Programs; program tables retained for migration) ──

export const cohortStatus = pgEnum('COHORT_STATUS', ['ACTIVE', 'INACTIVE', 'ARCHIVED']);

export const cohort = pgTable(
  'cohort',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow(),
    organizationId: uuid('organization_id').notNull(),
    name: varchar().notNull(),
    description: text(),
    coverImage: text('cover_image'),
    status: cohortStatus().default('ACTIVE').notNull(),
    createdByProfileId: uuid('created_by_profile_id')
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'cohort_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'cohort_created_by_profile_id_fkey'
    }),
    index('idx_cohort_organization_id').on(table.organizationId)
  ]
);

export const cohortCourse = pgTable(
  'cohort_course',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    cohortId: uuid('cohort_id').notNull(),
    courseId: uuid('course_id').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.cohortId],
      foreignColumns: [cohort.id],
      name: 'cohort_course_cohort_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'cohort_course_course_id_fkey'
    }).onDelete('cascade'),
    unique('cohort_course_cohort_id_course_id_unique').on(table.cohortId, table.courseId),
    index('idx_cohort_course_cohort_id').on(table.cohortId)
  ]
);

export const cohortMember = pgTable(
  'cohort_member',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    cohortId: uuid('cohort_id').notNull(),
    profileId: uuid('profile_id'),
    roleId: integer('role_id').notNull(),
    email: text(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.cohortId],
      foreignColumns: [cohort.id],
      name: 'cohort_member_cohort_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'cohort_member_profile_id_fkey'
    }),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [role.id],
      name: 'cohort_member_role_id_fkey'
    }),
    unique('cohort_member_cohort_id_profile_id_unique').on(table.cohortId, table.profileId),
    index('idx_cohort_member_cohort_id').on(table.cohortId),
    index('idx_cohort_member_profile_id').on(table.profileId)
  ]
);

export const cohortNewsfeed = pgTable(
  'cohort_newsfeed',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    authorId: uuid('author_id'),
    cohortId: uuid('cohort_id'),
    content: text(),
    reaction: jsonb()
      .default({ clap: [], smile: [], thumbsup: [], thumbsdown: [] })
      .$type<{ clap: string[]; smile: string[]; thumbsup: string[]; thumbsdown: string[] }>(),
    isPinned: boolean('is_pinned').default(false).notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [cohortMember.id],
      name: 'cohort_newsfeed_author_id_fkey'
    }),
    foreignKey({
      columns: [table.cohortId],
      foreignColumns: [cohort.id],
      name: 'cohort_newsfeed_cohort_id_fkey'
    }).onDelete('cascade'),
    index('idx_cohort_newsfeed_cohort_id').on(table.cohortId)
  ]
);

export const cohortNewsfeedComment = pgTable(
  'cohort_newsfeed_comment',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'cohort_newsfeed_comment_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    authorId: uuid('author_id'),
    content: text(),
    cohortNewsfeedId: uuid('cohort_newsfeed_id')
  },
  (table) => [
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [cohortMember.id],
      name: 'cohort_newsfeed_comment_author_id_fkey'
    }),
    foreignKey({
      columns: [table.cohortNewsfeedId],
      foreignColumns: [cohortNewsfeed.id],
      name: 'cohort_newsfeed_comment_cohort_newsfeed_id_fkey'
    }).onDelete('cascade')
  ]
);

export const cohortGoalType = pgEnum('COHORT_GOAL_TYPE', ['complete_all', 'n_of_m', 'score', 'pass_rate', 'readiness']);

export const cohortGoalDeadlineKind = pgEnum('COHORT_GOAL_DEADLINE_KIND', [
  'absolute',
  'relative_to_join',
  'recurring',
  'none'
]);

export const cohortGoalStatus = pgEnum('COHORT_GOAL_STATUS', ['active', 'archived']);

export const cohortGoalAssignmentStatus = pgEnum('COHORT_GOAL_ASSIGNMENT_STATUS', [
  'not_started',
  'in_progress',
  'completed',
  'at_risk',
  'overdue',
  'waived'
]);

export const cohortGoal = pgTable(
  'cohort_goal',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    cohortId: uuid('cohort_id').notNull(),
    title: varchar({ length: 255 }).notNull(),
    description: text(),
    type: cohortGoalType().notNull(),
    courseIds: jsonb('course_ids').$type<string[]>().default([]).notNull(),
    requiredCount: integer('required_count'),
    scoreThreshold: integer('score_threshold'),
    teamPassRateThreshold: integer('team_pass_rate_threshold'),
    deadlineKind: cohortGoalDeadlineKind('deadline_kind').default('none').notNull(),
    deadlineDate: timestamp('deadline_date', { withTimezone: true, mode: 'string' }),
    relativeDays: integer('relative_days'),
    recurringMonths: integer('recurring_months'),
    reminderDaysBefore: jsonb('reminder_days_before').$type<number[]>().default([7, 1]).notNull(),
    status: cohortGoalStatus().default('active').notNull(),
    createdByProfileId: uuid('created_by_profile_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.cohortId],
      foreignColumns: [cohort.id],
      name: 'cohort_goal_cohort_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdByProfileId],
      foreignColumns: [profile.id],
      name: 'cohort_goal_created_by_profile_id_fkey'
    }).onDelete('set null'),
    index('idx_cohort_goal_cohort_id').on(table.cohortId),
    index('idx_cohort_goal_status').on(table.status)
  ]
);

export const cohortGoalAssignment = pgTable(
  'cohort_goal_assignment',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    goalId: uuid('goal_id').notNull(),
    cohortMemberId: uuid('cohort_member_id').notNull(),
    dueDate: timestamp('due_date', { withTimezone: true, mode: 'string' }),
    status: cohortGoalAssignmentStatus().default('not_started').notNull(),
    completedCount: integer('completed_count').default(0).notNull(),
    requiredCount: integer('required_count').default(0).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    lastEvaluatedAt: timestamp('last_evaluated_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.goalId],
      foreignColumns: [cohortGoal.id],
      name: 'cohort_goal_assignment_goal_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.cohortMemberId],
      foreignColumns: [cohortMember.id],
      name: 'cohort_goal_assignment_cohort_member_id_fkey'
    }).onDelete('cascade'),
    unique('cohort_goal_assignment_goal_id_cohort_member_id_unique').on(table.goalId, table.cohortMemberId),
    index('idx_cohort_goal_assignment_goal_id').on(table.goalId),
    index('idx_cohort_goal_assignment_cohort_member_id').on(table.cohortMemberId),
    index('idx_cohort_goal_assignment_due_date').on(table.dueDate)
  ]
);

// ─── AI Token Usage ──────────────────────────────────────────────────────────

export const aiTokenUsage = pgTable(
  'ai_token_usage',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'ai_token_usage_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    courseId: uuid('course_id').notNull(),
    promptTokens: integer('prompt_tokens').notNull(),
    completionTokens: integer('completion_tokens').notNull(),
    costUnits: integer('cost_units'),
    model: text().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [organization.id],
      name: 'ai_token_usage_org_id_fkey'
    }),
    index('idx_ai_token_usage_org_month').on(table.orgId, table.createdAt)
  ]
);

// ─── AI Credit Balance ───────────────────────────────────────────────────────

export const aiCreditBalance = pgTable(
  'ai_credit_balance',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'ai_credit_balance_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    orgId: uuid('org_id').notNull(),
    balance: integer().notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [organization.id],
      name: 'ai_credit_balance_org_id_fkey'
    }),
    unique('ai_credit_balance_org_id_key').on(table.orgId)
  ]
);

export const aiCreditPurchase = pgTable(
  'ai_credit_purchase',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'ai_credit_purchase_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    orgId: uuid('org_id').notNull(),
    triggeredBy: uuid('triggered_by'),
    provider: text().notNull().default('polar'),
    providerOrderId: text('provider_order_id').notNull(),
    tokens: integer().notNull(),
    quantity: integer().notNull().default(1),
    unitPriceCents: integer('unit_price_cents').notNull().default(0),
    currency: text().notNull().default('USD'),
    payload: jsonb(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [organization.id],
      name: 'ai_credit_purchase_org_id_fkey'
    }),
    foreignKey({
      columns: [table.triggeredBy],
      foreignColumns: [profile.id],
      name: 'ai_credit_purchase_triggered_by_fkey'
    }),
    unique('ai_credit_purchase_provider_order_id_key').on(table.providerOrderId),
    index('idx_ai_credit_purchase_org_created').on(table.orgId, table.createdAt)
  ]
);

// ─── AI Tutor Fair-Use ───────────────────────────────────────────────────────

export const aiTutorMessageCount = pgTable(
  'ai_tutor_message_count',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'ai_tutor_message_count_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    /** First day of the calendar month this counter covers. */
    periodStart: date('period_start').notNull(),
    messageCount: integer('message_count').notNull().default(0),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true, mode: 'string' }),
    capHitAt: timestamp('cap_hit_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [organization.id],
      name: 'ai_tutor_message_count_org_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [profile.id],
      name: 'ai_tutor_message_count_user_id_fkey'
    }).onDelete('cascade'),
    unique('ai_tutor_message_count_org_user_period_key').on(table.orgId, table.userId, table.periodStart),
    index('idx_ai_tutor_message_count_org_period').on(table.orgId, table.periodStart),
    index('idx_ai_tutor_message_count_user').on(table.userId, table.periodStart)
  ]
);

export const aiTutorCapEvent = pgTable(
  'ai_tutor_cap_event',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'ai_tutor_cap_event_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    courseId: uuid('course_id'),
    /** 'cap_reached' | 'pool_exhausted' | 'tutor_disabled' */
    eventType: text('event_type').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [organization.id],
      name: 'ai_tutor_cap_event_org_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [profile.id],
      name: 'ai_tutor_cap_event_user_id_fkey'
    }).onDelete('cascade'),
    index('idx_ai_tutor_cap_event_org_occurred').on(table.orgId, table.occurredAt),
    index('idx_ai_tutor_cap_event_user').on(table.userId, table.occurredAt)
  ]
);

export const aiChatConversation = pgTable(
  'ai_chat_conversation',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    courseId: uuid('course_id').notNull(),
    userId: uuid('user_id').notNull(),
    title: text().default('New conversation'),
    messages: jsonb().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'ai_chat_conversation_course_id_fkey'
    }),
    index('idx_ai_chat_conversation_course_user').on(table.courseId, table.userId)
  ]
);

export const aiChatModelContext = pgTable(
  'ai_chat_model_context',
  {
    conversationId: uuid('conversation_id').primaryKey(),
    courseId: uuid('course_id').notNull(),
    userId: uuid('user_id').notNull(),
    modelSummary: text('model_summary').notNull().default(''),
    compactedThroughMessageId: text('compacted_through_message_id'),
    sourceIds: jsonb('source_ids').default([]).notNull().$type<string[]>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.conversationId],
      foreignColumns: [aiChatConversation.id],
      name: 'ai_chat_model_context_conversation_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'ai_chat_model_context_course_id_fkey'
    }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [profile.id],
      name: 'ai_chat_model_context_user_id_fkey'
    }).onDelete('cascade'),
    index('idx_ai_chat_model_context_course_user').on(table.courseId, table.userId)
  ]
);

export const aiChatDocument = pgTable(
  'ai_chat_document',
  {
    id: text().primaryKey(),
    conversationId: uuid('conversation_id').notNull(),
    courseId: uuid('course_id').notNull(),
    userId: uuid('user_id').notNull(),
    assetId: uuid('asset_id'),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    text: text().notNull(),
    wordCount: integer('word_count').notNull().default(0),
    pageCount: integer('page_count'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.conversationId],
      foreignColumns: [aiChatConversation.id],
      name: 'ai_chat_document_conversation_id_fkey'
    }).onDelete('cascade'),
    index('idx_ai_chat_document_conversation').on(table.conversationId)
  ]
);

export const aiAgentRun = pgTable(
  'ai_agent_run',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    orgId: uuid('org_id').notNull(),
    courseId: uuid('course_id').notNull(),
    conversationId: uuid('conversation_id'),
    userId: uuid('user_id').notNull(),
    status: aiAgentRunStatus('status').default('queued').notNull(),
    phase: varchar({ length: 64 }).default('planning').notNull(),
    progressPercent: integer('progress_percent').default(0).notNull(),
    currentStepKey: varchar('current_step_key', { length: 128 }),
    approvedPlan: jsonb('approved_plan').$type<Record<string, unknown> | null>(),
    executionCursor: jsonb('execution_cursor').default({}).notNull().$type<Record<string, unknown>>(),
    sourceIds: jsonb('source_ids').default([]).notNull().$type<string[]>(),
    modelSummary: text('model_summary').notNull().default(''),
    queuedInstructions: jsonb('queued_instructions')
      .default([])
      .notNull()
      .$type<Array<{ id: string; text: string; createdBy: string; createdAt: string }>>(),
    lastError: jsonb('last_error').$type<{ code: string; message: string; details?: unknown } | null>(),
    attempt: integer().default(0).notNull(),
    maxAttempts: integer('max_attempts').default(3).notNull(),
    workerId: text('worker_id'),
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'string' }),
    cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true, mode: 'string' }),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [organization.id],
      name: 'ai_agent_run_org_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'ai_agent_run_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.conversationId],
      foreignColumns: [aiChatConversation.id],
      name: 'ai_agent_run_conversation_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [profile.id],
      name: 'ai_agent_run_user_id_fkey'
    }).onDelete('cascade'),
    index('idx_ai_agent_run_course_user').on(table.courseId, table.userId),
    index('idx_ai_agent_run_org_status').on(table.orgId, table.status),
    index('idx_ai_agent_run_conversation').on(table.conversationId),
    index('idx_ai_agent_run_updated_at').on(table.updatedAt)
  ]
);

export const aiAgentRunStep = pgTable(
  'ai_agent_run_step',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    runId: uuid('run_id').notNull(),
    stepKey: varchar('step_key', { length: 128 }).notNull(),
    stepType: varchar('step_type', { length: 64 }).notNull(),
    status: aiAgentRunStatus('status').default('queued').notNull(),
    inputHash: text('input_hash'),
    input: jsonb().$type<Record<string, unknown> | null>(),
    output: jsonb().$type<Record<string, unknown> | null>(),
    outputIds: jsonb('output_ids').default([]).notNull().$type<string[]>(),
    idempotencyKey: text('idempotency_key'),
    error: jsonb().$type<{ code: string; message: string; details?: unknown } | null>(),
    attempt: integer().default(0).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.runId],
      foreignColumns: [aiAgentRun.id],
      name: 'ai_agent_run_step_run_id_fkey'
    }).onDelete('cascade'),
    unique('ai_agent_run_step_run_step_unique').on(table.runId, table.stepKey),
    index('idx_ai_agent_run_step_run_status').on(table.runId, table.status)
  ]
);

export const aiAgentRunEvent = pgTable(
  'ai_agent_run_event',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity({
      name: 'ai_agent_run_event_id_seq',
      startWith: 1,
      increment: 1,
      minValue: 1,
      cache: 1
    }),
    runId: uuid('run_id').notNull(),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    message: text(),
    payload: jsonb().$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.runId],
      foreignColumns: [aiAgentRun.id],
      name: 'ai_agent_run_event_run_id_fkey'
    }).onDelete('cascade'),
    index('idx_ai_agent_run_event_run_created').on(table.runId, table.createdAt)
  ]
);

// ─── BullMQ Job State (Postgres source of truth) ─────────────────────────────
// User-visible status for queued/long-running domain runs. BullMQ holds the
// operational job; these tables hold the entity the dashboard polls and
// resumes against. See prd/notification-system and the bullmq plan.

export const jobStatus = pgEnum('JOB_STATUS', ['queued', 'running', 'completed', 'failed', 'canceled']);

/**
 * `media_job` — one user-facing media post-processing run (per uploaded asset).
 * The BullMQ FlowProducer orchestrates one or more attempts; this row stores
 * the latest status the dashboard polls.
 */
export const mediaJob = pgTable(
  'media_job',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    /** Snapshot of who started this run; never re-derived inside the worker. */
    triggeredByProfileId: uuid('triggered_by_profile_id'),
    status: jobStatus().default('queued').notNull(),
    stage: varchar({ length: 64 }),
    progressPercent: integer('progress_percent').default(0),
    /** Latest BullMQ root job id from the FlowProducer tree. Operational only. */
    rootJobId: text('root_job_id'),
    /** All BullMQ job ids for this run, keyed by job name (operational). */
    jobIds: jsonb('job_ids').default({}).$type<Record<string, string>>(),
    attempt: integer().default(0).notNull(),
    maxAttempts: integer('max_attempts').default(3).notNull(),
    cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true, mode: 'string' }),
    /** Provider/cost data once we wire transcription billing. */
    costCents: integer('cost_cents').default(0),
    result: jsonb().$type<Record<string, unknown> | null>(),
    error: jsonb().$type<{ code: string; message: string; details?: unknown } | null>(),
    warnings: jsonb().default([]).$type<string[]>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'media_job_organization_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.assetId],
      foreignColumns: [asset.id],
      name: 'media_job_asset_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.triggeredByProfileId],
      foreignColumns: [profile.id],
      name: 'media_job_triggered_by_profile_id_fkey'
    }).onDelete('set null'),
    index('idx_media_job_asset_id').on(table.assetId),
    index('idx_media_job_org_status').on(table.organizationId, table.status),
    index('idx_media_job_updated_at').on(table.updatedAt)
  ]
);

/**
 * `job_step` — generic checkpoint ledger for any queued domain run. Workers
 * look up `(runId, stepKey)` first and short-circuit if the step has a result,
 * which makes BullMQ retries safe against partial completion.
 */
export const jobStep = pgTable(
  'job_step',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    /** The owning domain (e.g. `media`, `course-import`, `onboarding-bootstrap`). */
    domain: varchar({ length: 64 }).notNull(),
    /** Domain run id (e.g. `media_job.id`). */
    runId: uuid('run_id').notNull(),
    /** Stable key for this step (e.g. `probe-metadata`). */
    stepKey: varchar('step_key', { length: 96 }).notNull(),
    status: jobStatus().default('queued').notNull(),
    /** Hash of inputs to detect changed inputs across retries. */
    inputHash: text('input_hash'),
    /** Provider id (whisper job id, ffmpeg run id, etc.) for de-dup. */
    providerId: text('provider_id'),
    result: jsonb().$type<Record<string, unknown> | null>(),
    error: jsonb().$type<{ code: string; message: string; details?: unknown } | null>(),
    attempt: integer().default(0).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    unique('job_step_run_step_unique').on(table.domain, table.runId, table.stepKey),
    index('idx_job_step_run').on(table.domain, table.runId)
  ]
);

/**
 * Whisper-derived transcript + captions artifact for an uploaded video asset.
 * One row per asset (re-transcribe replaces via upsert on asset_id).
 */
export const mediaTranscript = pgTable(
  'media_transcript',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    mediaJobId: uuid('media_job_id'),
    language: varchar({ length: 8 }).notNull(),
    provider: varchar({ length: 32 }).default('openai').notNull(),
    model: varchar({ length: 64 }).default('whisper-1').notNull(),
    text: text().notNull(),
    segments: jsonb().$type<{ start: number; end: number; text: string }[]>().notNull(),
    vttStorageKey: text('vtt_storage_key').notNull(),
    vttBucket: text('vtt_bucket').notNull(),
    durationSeconds: integer('duration_seconds'),
    costCents: integer('cost_cents').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'media_transcript_organization_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.assetId],
      foreignColumns: [asset.id],
      name: 'media_transcript_asset_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.mediaJobId],
      foreignColumns: [mediaJob.id],
      name: 'media_transcript_media_job_id_fkey'
    })
      .onUpdate('cascade')
      .onDelete('set null'),
    unique('media_transcript_asset_id_unique').on(table.assetId),
    index('idx_media_transcript_asset').on(table.assetId)
  ]
);

/**
 * `dead_letter_job` — terminal failure record after BullMQ exhausts attempts
 * or a domain explicitly dead-letters a run. Drives the admin retry/replay UI
 * and Tinybird/Slack alerting.
 */
export const deadLetterJob = pgTable(
  'dead_letter_job',
  {
    id: uuid()
      .default(sql`gen_random_uuid()`)
      .primaryKey()
      .notNull(),
    organizationId: uuid('organization_id'),
    domain: varchar({ length: 64 }).notNull(),
    runId: uuid('run_id'),
    queueName: varchar('queue_name', { length: 64 }).notNull(),
    jobName: varchar('job_name', { length: 96 }).notNull(),
    /** Original BullMQ job id. */
    bullmqJobId: text('bullmq_job_id'),
    payload: jsonb().$type<Record<string, unknown>>(),
    error: jsonb().$type<{ code: string; message: string; stack?: string }>(),
    attempts: integer().default(0).notNull(),
    /** Optional pointer to a replay job once an operator retries. */
    replayedAt: timestamp('replayed_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    index('idx_dead_letter_job_domain_created').on(table.domain, table.createdAt),
    index('idx_dead_letter_job_org_created').on(table.organizationId, table.createdAt)
  ]
);

// PearlLMS Phase 1: one shared audit trail for sensitive actions (user management, profile
// edits now; results/allocations/approvals in later phases). NO foreign keys — audit rows
// must survive deletion of the actor/org/entity. metadata records identifiers + changed-field
// NAMES only, never PII values (enforced by recordAudit + docs/AUDIT.md).
export const auditEvent = pgTable(
  'audit_event',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    actorUserId: uuid('actor_user_id'),
    organizationId: uuid('organization_id'),
    action: text().notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    metadata: jsonb().default({}).$type<Record<string, unknown>>().notNull()
  },
  (table) => [
    index('idx_audit_event_actor').on(table.actorUserId),
    index('idx_audit_event_org').on(table.organizationId),
    index('idx_audit_event_action').on(table.action),
    index('idx_audit_event_entity').on(table.entityType, table.entityId),
    index('idx_audit_event_occurred_at').on(table.occurredAt)
  ]
);

// PearlLMS Phase 10 (hardening): system event log — auth outcomes, API errors and client errors for admin
// diagnosis. Mirrors audit_event: NO foreign keys so rows survive user/org deletion. Written ONLY via
// recordSystemEvent (best-effort, never throws) which masks the IP and caps message/stack (LOG-1 PII rules).
export const systemEventLog = pgTable(
  'system_event_log',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    eventType: text('event_type').notNull(),
    severity: text().notNull(),
    userId: uuid('user_id'),
    userEmail: text('user_email'),
    ipMasked: text('ip_masked'),
    path: text(),
    method: text(),
    httpStatus: integer('http_status'),
    message: text(),
    stack: text(),
    organizationId: uuid('organization_id'),
    correlationId: text('correlation_id'),
    metadata: jsonb().$type<Record<string, unknown>>()
  },
  (table) => [
    index('idx_system_event_log_org_occurred').on(table.organizationId, table.occurredAt.desc()),
    index('idx_system_event_log_event_type').on(table.eventType),
    index('idx_system_event_log_severity').on(table.severity),
    index('idx_system_event_log_occurred_at').on(table.occurredAt),
    index('idx_system_event_log_user_email').on(table.userEmail)
  ]
);

// PearlLMS Phase 1: enrolment PII, isolated in its OWN 1:1 table so it can never be joined into a
// general serializer. Admin read/write only (Tutor/Manager/Learner get nothing — least privilege;
// ethnicity + disability are special-category data). Edits audited as `profile.updated` (field
// names only). This data feeds nothing else in the platform.
export const learnerProfile = pgTable(
  'learner_profile',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid('user_id').notNull(),
    dateOfBirth: date('date_of_birth', { mode: 'string' }),
    niNumber: text('ni_number'),
    gender: text(),
    ethnicity: text(),
    disability: text(),
    address: text(),
    aebRegion: text('aeb_region'),
    collegeRef: text('college_ref'),
    notes: text(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [profile.id],
      name: 'learner_profile_user_id_fkey'
    }).onDelete('cascade'),
    unique('learner_profile_user_id_key').on(table.userId)
  ]
);

// ── Coursework loop (PearlLMS Phase 3) ────────────────────────────────────────────────────────────
// Clean tables for the core loop, deliberately NOT reusing the quiz-bound `submission`/`exercise`
// stack (which is exercise-keyed, points-graded, and course-team-authz'd — see docs/LOOP-MODEL.md).
// A learner uploads coursework against a unit (versioned, history kept); an ALLOCATED tutor records a
// Pass/Refer verdict + written feedback (recorded off-platform — the system only stores it).

// Provider-wide tutor↔learner pairing. A tutor sees only learners allocated to them (isAllocatedTutor
// reads this). Removal = delete the row (reallocation). learner_id/tutor_id are profile.id (= user id).
export const tutorAllocation = pgTable(
  'tutor_allocation',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    tutorId: uuid('tutor_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    createdBy: uuid('created_by'),
    // false = the link covers ALL of the learner's courses (every pre-existing row). true = ONLY the courses
    // listed in tutor_allocation_course (none listed = no course access — fails closed).
    scoped: boolean('scoped').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'tutor_allocation_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tutorId],
      foreignColumns: [profile.id],
      name: 'tutor_allocation_tutor_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'tutor_allocation_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'tutor_allocation_created_by_fkey'
    }).onDelete('set null'),
    unique('tutor_allocation_pair_unique').on(table.tutorId, table.learnerId),
    index('idx_tutor_allocation_tutor').on(table.tutorId),
    index('idx_tutor_allocation_learner').on(table.learnerId)
  ]
);

// Per-course scope of a tutor_allocation link (only read when tutor_allocation.scoped = true). One row per
// (link, course) the tutor handles for that learner. Cascades with the link and with the course.
export const tutorAllocationCourse = pgTable(
  'tutor_allocation_course',
  {
    allocationId: uuid('allocation_id').notNull(),
    courseId: uuid('course_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.allocationId],
      foreignColumns: [tutorAllocation.id],
      name: 'tutor_allocation_course_allocation_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'tutor_allocation_course_course_id_fkey'
    }).onDelete('cascade'),
    primaryKey({ columns: [table.allocationId, table.courseId], name: 'tutor_allocation_course_pkey' }),
    index('idx_tutor_allocation_course_course').on(table.courseId)
  ]
);

// A learner's coursework upload against ONE assessment item within a unit (lesson), versioned per
// (learner, lesson, assessment_key). learner_id is profile.id so ownership is `actor.userId ===
// learner_id`. Files live under the private `coursework/{courseId}/{learnerId}/{lessonId}/{assessmentSlug}/
// {version}/…` bucket prefix. Rows are never deleted (full resubmission history retained).
// status: 'submitted' → 'resulted'.
//
// PearlLMS Phase 8 (assessments):
//   assessment_key  = the lesson.documents[].key of the tagged workbook/casestudy/assignment this answers.
//                     Nullable ONLY for legacy pre-Phase-8 unit-level rows; every new row carries it.
//   submission_type = 'final' (graded PASS/REFER, gates the unit) | 'draft' (feedback-only, never gates).
export const courseworkSubmission = pgTable(
  'coursework_submission',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    learnerId: uuid('learner_id').notNull(),
    courseId: uuid('course_id').notNull(),
    lessonId: uuid('lesson_id').notNull(),
    assessmentKey: varchar('assessment_key'),
    submissionType: varchar('submission_type').default('final').notNull(),
    version: integer().default(1).notNull(),
    files: jsonb().default([]).$type<{ key: string; name: string; size?: number; type?: string }[]>().notNull(),
    // Optional learner note attached to this submission version (Moodle "Submission comments"). Text only.
    comment: text(),
    status: varchar().default('submitted').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'coursework_submission_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'coursework_submission_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.lessonId],
      foreignColumns: [lesson.id],
      name: 'coursework_submission_lesson_id_fkey'
    }).onDelete('cascade'),
    // One version sequence per assessment item (per learner). NULLS NOT DISTINCT so the legacy
    // unit-level rows (null assessment_key) still can't duplicate a (learner, lesson, version).
    unique('coursework_submission_learner_lesson_assessment_version_unique')
      .on(table.learnerId, table.lessonId, table.assessmentKey, table.version)
      .nullsNotDistinct(),
    index('idx_coursework_submission_learner_lesson').on(table.learnerId, table.lessonId),
    index('idx_coursework_submission_course').on(table.courseId),
    // Phase B: file-key ownership lookups (`files @> '[{"key": ...}]'`) on every coursework download.
    index('idx_coursework_submission_files_gin').using('gin', table.files.op('jsonb_path_ops'))
  ]
);

// The tutor's response to one submission version — one row per version. `result` is a RESULT_VALUES
// value (config-driven, not a Postgres enum), enforced at the validation layer. A REFER lets the
// learner resubmit (a new coursework_submission version); a PASS is terminal for the unit.
//
// PearlLMS Phase 8: `kind` discriminates 'verdict' (result = PASS/REFER, on a FINAL submission — gates
// the unit) from 'draft' (result = NULL, feedback-only, on a DRAFT submission — never gates). Hence
// `result` is nullable: it is required for kind='verdict' and null for kind='draft' (enforced in the
// marking service, not the column).
export const courseworkResult = pgTable(
  'coursework_result',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    submissionId: uuid('submission_id').notNull(),
    kind: varchar().default('verdict').notNull(),
    result: varchar(),
    feedback: text(),
    // Tutor's uploaded feedback files (Moodle "Feedback files") — typically the learner's workbook marked
    // up with feedback. Stored under the coursework-feedback/ bucket prefix; the learner can view/download
    // their own. Same shape as submission files.
    feedbackFiles: jsonb('feedback_files')
      .default([])
      .$type<{ key: string; name: string; size?: number; type?: string }[]>()
      .notNull(),
    recordedBy: uuid('recorded_by'),
    recordedAt: timestamp('recorded_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.submissionId],
      foreignColumns: [courseworkSubmission.id],
      name: 'coursework_result_submission_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.recordedBy],
      foreignColumns: [profile.id],
      name: 'coursework_result_recorded_by_fkey'
    }).onDelete('set null'),
    unique('coursework_result_submission_unique').on(table.submissionId),
    index('idx_coursework_result_submission').on(table.submissionId),
    // Phase B: feedback-file key lookups (`feedback_files @> ...`); this table has no learner column.
    index('idx_coursework_result_feedback_files_gin').using('gin', table.feedbackFiles.op('jsonb_path_ops'))
  ]
);

// PearlLMS Phase 9 — accumulated ACTIVE time a learner has spent ON a unit (lesson), for the tutor
// progression view's per-unit + per-course "Time Spent". One row per (learner, lesson); `seconds` is
// incremented by a wall-clock-capped heartbeat while the learner has the unit open + is active (modelled
// on lesson_video_progress's `beat`). courseId is denormalised for cheap per-course aggregation. This is
// on-platform VIEWING time and accrues only from when tracking ships — no historical backfill.
export const unitTimeSpent = pgTable(
  'unit_time_spent',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    learnerId: uuid('learner_id').notNull(),
    courseId: uuid('course_id').notNull(),
    lessonId: uuid('lesson_id').notNull(),
    seconds: integer().default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'unit_time_spent_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'unit_time_spent_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.lessonId],
      foreignColumns: [lesson.id],
      name: 'unit_time_spent_lesson_id_fkey'
    }).onDelete('cascade'),
    unique('unit_time_spent_learner_lesson_unique').on(table.learnerId, table.lessonId),
    index('idx_unit_time_spent_learner').on(table.learnerId),
    index('idx_unit_time_spent_course').on(table.courseId)
  ]
);

// PearlLMS — monthly-bucketed study time per (learner, course, calendar month 'YYYY-MM'). Written ALONGSIDE
// the running total (unit_time_spent) by the same lesson-view heartbeat, so the learner home can draw a
// study-hours-over-time chart (the running total is a single number with no history). Additive; no
// back-history (buckets fill from first study after this ships). Summed by month for the chart.
export const unitTimeMonthly = pgTable(
  'unit_time_monthly',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    learnerId: uuid('learner_id').notNull(),
    courseId: uuid('course_id').notNull(),
    yearMonth: varchar('year_month', { length: 7 }).notNull(), // 'YYYY-MM' (UTC)
    seconds: integer().default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'unit_time_monthly_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'unit_time_monthly_course_id_fkey'
    }).onDelete('cascade'),
    unique('unit_time_monthly_learner_course_month_unique').on(table.learnerId, table.courseId, table.yearMonth),
    index('idx_unit_time_monthly_learner').on(table.learnerId),
    index('idx_unit_time_monthly_learner_month').on(table.learnerId, table.yearMonth)
  ]
);

// PearlLMS Phase 5 — durable per-learner-per-course COMPLETION record (docs/PROGRESS-MODEL.md §2). Written
// transactionally with the tutor result that completes the course (every NON-EXEMPT unit passed); the
// UNIQUE(learner,course) constraint is the idempotency backstop (check-and-insert via ON CONFLICT DO
// NOTHING). This is a timestamped milestone event — the boolean is always reconciled from live results, this
// row is the authoritative DATE. Distinct from the stock compliance `course_completion_record` (recurring
// cycles); this is the result-derived apprenticeship completion.
export const courseCompletion = pgTable(
  'course_completion',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    learnerId: uuid('learner_id').notNull(),
    courseId: uuid('course_id').notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'course_completion_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'course_completion_course_id_fkey'
    }).onDelete('cascade'),
    unique('course_completion_learner_course_unique').on(table.learnerId, table.courseId),
    index('idx_course_completion_course').on(table.courseId),
    index('idx_course_completion_learner').on(table.learnerId)
  ]
);

// PearlLMS Phase 6 — the in-app notification centre (docs/COMMS-MODEL.md §4). One row per recipient per
// event; ALWAYS written (email is separately gated by notification_preference). `type` is a config-driven
// varchar (NOTIFICATION_TYPES, no pg enum). Subject is a polymorphic (entity_type, entity_id) pair — FK-less
// so one table serves every source without a column per source; the reader resolves/skips dangling refs.
export const notification = pgTable(
  'notification',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid('user_id').notNull(),
    type: varchar().notNull(),
    entityType: varchar('entity_type'),
    entityId: uuid('entity_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    readAt: timestamp('read_at', { withTimezone: true, mode: 'string' }),
    // Who caused it (learner / tutor / message sender). Nullable, no FK: rows predate it; readers fall back.
    actorId: uuid('actor_id'),
    // Submission type (draft | final) for submission.created / result.recorded rows.
    variant: varchar()
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [profile.id],
      name: 'notification_user_id_fkey'
    }).onDelete('cascade'),
    index('idx_notification_user').on(table.userId),
    index('idx_notification_user_unread').on(table.userId, table.readAt),
    // Phase B: the bell list (newest first per user). Ascending on purpose: Postgres scans it
    // backwards for `ORDER BY created_at DESC` (NULLS FIRST), whereas drizzle's .desc() would emit
    // DESC NULLS LAST, which the planner cannot use to satisfy that sort.
    index('idx_notification_user_created').on(table.userId, table.createdAt)
  ]
);

// PearlLMS Phase 6 — per-user, per-category email preference for the comms framework. One row per
// (user, category); ABSENCE means "use the config default" (NOTIFICATION_EMAIL_DEFAULTS) — rows are only
// written when a user changes a toggle. Separate from the stock organizationmember_email_notifications
// (which stays for the stock course/cohort emails); this table owns the Phase-6 comms categories.
export const notificationPreference = pgTable(
  'notification_preference',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid('user_id').notNull(),
    category: varchar().notNull(),
    emailEnabled: boolean('email_enabled').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [profile.id],
      name: 'notification_preference_user_id_fkey'
    }).onDelete('cascade'),
    unique('notification_preference_user_category_unique').on(table.userId, table.category),
    index('idx_notification_preference_user').on(table.userId)
  ]
);

// PearlLMS Phase 6 Step 4 — one message thread per allocated tutor↔learner PAIR (docs/COMMS-MODEL.md §4, D4).
// Bound by the (tutor_id, learner_id) pair, NOT a FK to tutor_allocation.id — reallocation DELETEs the
// allocation row and a cascade off it would wipe the conversation. Writability is re-checked live via
// isAllocatedTutor; archived_at makes a thread read-only after reallocation without deleting it (a re-
// allocated same pair reactivates by clearing archived_at). UNIQUE(tutor, learner) mirrors tutor_allocation.
export const messageThread = pgTable(
  'message_thread',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    tutorId: uuid('tutor_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'message_thread_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tutorId],
      foreignColumns: [profile.id],
      name: 'message_thread_tutor_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'message_thread_learner_id_fkey'
    }).onDelete('cascade'),
    unique('message_thread_pair_unique').on(table.tutorId, table.learnerId),
    index('idx_message_thread_tutor').on(table.tutorId),
    index('idx_message_thread_learner').on(table.learnerId)
  ]
);

// A single TEXT message in a thread. There is NO attachment column — messages are text only (coursework
// travels only through the submission flow). Rows are append-only (never edited/deleted in MVP).
export const message = pgTable(
  'message',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    threadId: uuid('thread_id').notNull(),
    senderId: uuid('sender_id').notNull(),
    body: text().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.threadId],
      foreignColumns: [messageThread.id],
      name: 'message_thread_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.senderId],
      foreignColumns: [profile.id],
      name: 'message_sender_id_fkey'
    }).onDelete('cascade'),
    index('idx_message_thread').on(table.threadId),
    index('idx_message_thread_created').on(table.threadId, table.createdAt)
  ]
);

// Per-participant read cursor for a thread (cheaper than per-message rows for a 2-party conversation).
// Unread = message.created_at > last_read_at AND sender_id != me.
export const messageRead = pgTable(
  'message_read',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    threadId: uuid('thread_id').notNull(),
    profileId: uuid('profile_id').notNull(),
    lastReadAt: timestamp('last_read_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.threadId],
      foreignColumns: [messageThread.id],
      name: 'message_read_thread_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId],
      foreignColumns: [profile.id],
      name: 'message_read_profile_id_fkey'
    }).onDelete('cascade'),
    unique('message_read_thread_profile_unique').on(table.threadId, table.profileId),
    index('idx_message_read_profile').on(table.profileId)
  ]
);

// PearlLMS Phase 6 Step 5 — a staff announcement / broadcast (docs/COMMS-MODEL.md §4). Publish-immediate (no
// drafts/scheduling). Slim by design — no reactions, no comments (the stock newsfeed's baggage is deliberately
// not inherited). author_id is nullable set-null so the row survives the author's deletion.
//
// PearlLMS broadcast extension — `audience_type` is the source of truth for who receives it:
//   all_learners : every STUDENT in the org (legacy provider-wide; course_id NULL)
//   all_tutors   : every TUTOR in the org
//   course       : the enrolled learners of `course_id`
//   learner      : the single learner `target_user_id`
//   tutor        : the learners allocated under the tutor `target_user_id`
// `course_id` is kept for the `course` audience; `target_user_id` carries the learner/tutor for the targeted
// audiences. archived_at (admin-hidden from recipients, kept in history) and deleted_at (soft-delete) let an
// admin retract a broadcast sent by mistake without hard-deleting the row.
export const announcement = pgTable(
  'announcement',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    authorId: uuid('author_id'),
    courseId: uuid('course_id'),
    audienceType: varchar('audience_type').default('all_learners').notNull(),
    targetUserId: uuid('target_user_id'),
    title: varchar().notNull(),
    body: text().notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'string' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'string' })
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'announcement_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [profile.id],
      name: 'announcement_author_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.courseId],
      foreignColumns: [course.id],
      name: 'announcement_course_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.targetUserId],
      foreignColumns: [profile.id],
      name: 'announcement_target_user_id_fkey'
    }).onDelete('cascade'),
    index('idx_announcement_org').on(table.organizationId),
    index('idx_announcement_course').on(table.courseId),
    index('idx_announcement_target_user').on(table.targetUserId),
    index('idx_announcement_published').on(table.publishedAt)
  ]
);

// PearlLMS — periodic learner→tutor feedback (the "every-N-units" popup). The learner is prompted after 2
// passed units and every 5 thereafter (milestones 2, 7, 12, …); the UNIQUE (learner_id, milestone) index
// makes a milestone's feedback idempotent and non-stacking — exactly one row per 5-unit window. tutor_name
// is SNAPSHOTTED at submit so the admin-only view stays stable if the tutor is later removed (tutor_id then
// set-null). Ratings are 1–5; only overall_rating is required. This row is the store — it is shown ONLY to
// admins (Reports → Tutor feedback). No PII ever goes to the audit log; the row itself holds the content.
export const tutorFeedback = pgTable(
  'tutor_feedback',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    tutorId: uuid('tutor_id'),
    tutorName: varchar('tutor_name').notNull(),
    milestone: integer().notNull(),
    overallRating: integer('overall_rating').notNull(),
    communicationRating: integer('communication_rating'),
    helpfulnessRating: integer('helpfulness_rating'),
    knowledgeRating: integer('knowledge_rating'),
    comment: text(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'tutor_feedback_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'tutor_feedback_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tutorId],
      foreignColumns: [profile.id],
      name: 'tutor_feedback_tutor_id_fkey'
    }).onDelete('set null'),
    uniqueIndex('tutor_feedback_learner_milestone_unique').on(table.learnerId, table.milestone),
    index('idx_tutor_feedback_org').on(table.organizationId),
    index('idx_tutor_feedback_tutor').on(table.tutorId)
  ]
);

// PearlLMS Phase 7 — a public registration is a PENDING APPLICATION, never an account (docs/ONBOARDING-MODEL.md
// §3). The public form writes ONLY here; approval (Manager/Admin) later composes the Phase-5 onboardLearner
// service to create the actual user + enrolment. One-way status: pending → approved | rejected. No credential,
// no session, nothing readable by the applicant — the row is inert until staff act.
export const registration = pgTable(
  'registration',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    fullName: varchar('full_name').notNull(),
    email: varchar().notNull(), // stored lowercased + trimmed
    requestedCourseId: uuid('requested_course_id'), // the course of interest; approval can change it
    status: varchar().default('pending').notNull(), // REGISTRATION_STATUS config (no pg-enum)
    decisionNote: text('decision_note'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull() // = submitted_at
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'registration_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.requestedCourseId],
      foreignColumns: [course.id],
      name: 'registration_requested_course_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.decidedBy],
      foreignColumns: [profile.id],
      name: 'registration_decided_by_fkey'
    }).onDelete('set null'),
    index('idx_registration_org_status_created').on(table.organizationId, table.status, table.createdAt),
    // Phase B: at most one OPEN application per email per org (emails are stored lowercased). Makes the
    // public form's check-then-insert race-safe; insertRegistration uses ON CONFLICT DO NOTHING.
    uniqueIndex('uq_registration_pending_org_email')
      .on(table.organizationId, table.email)
      .where(sql`${table.status} = 'pending'`)
  ]
);

// PearlLMS Phase 7 Step 4 — a learner's identity-verification record (docs/ONBOARDING-MODEL.md §3, D2). ONE
// current state per learner (unique learner_id, upserted). Records WHO verified, WHEN, by what METHOD, plus an
// optional staff note — and NOTHING ELSE: there is no document/file/upload column anywhere. Informational only;
// it gates nothing (Phase-4 unlock is untouched).
export const idVerification = pgTable(
  'id_verification',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    learnerId: uuid('learner_id').notNull(),
    status: varchar().default('not_verified').notNull(), // ID_VERIFICATION_STATUS config
    method: varchar(), // ID_VERIFICATION_METHODS config; null until verified
    verifiedBy: uuid('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'string' }),
    note: text(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'id_verification_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.verifiedBy],
      foreignColumns: [profile.id],
      name: 'id_verification_verified_by_fkey'
    }).onDelete('set null'),
    unique('id_verification_learner_id_key').on(table.learnerId)
  ]
);

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Gecko Apprenticeships (docs/APPRENTICESHIP.md). An apprenticeship PROGRAMME (its own catalogue, parallel to diploma courses —
// never a course row) holds qualifications → units → criteria. A learner's evidence is mapped to criteria (learner proposes, tutor confirms); only ACCEPTED evidence
// counts. appr_enrolment / appr_enrolment_unit carry a progress CACHE recomputed in the same transaction as every
// write (rules: @cio/utils/functions/apprenticeship-progress), so lists never recompute on read. Statuses are
// varchar validated against @cio/utils/constants/apprenticeship (no Postgres enums). Learners are ordinary org learners
// (profile + tutor_allocation reused); nothing here is read by the diploma flow and no diploma table is touched.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

// An apprenticeship programme (e.g. "Adult Care Worker L2"). status: ACTIVE | ARCHIVED (archived = hidden from
// pickers, data kept). reference = standard / qualification code shown in lists.
export const apprProgramme = pgTable(
  'appr_programme',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    title: varchar().notNull(),
    description: text(),
    reference: varchar(),
    awardingBody: varchar('awarding_body'),
    level: varchar(),
    status: varchar().default('ACTIVE').notNull(),
    // Weeks between progress reviews (first review = learner start + interval).
    reviewIntervalWeeks: integer('review_interval_weeks').default(12).notNull(),
    // Gateway checklist: [{key, label, kind AUTO_UNITS | AUTO_OTJ | MANUAL}]. Null = APPR_DEFAULT_GATEWAY_CHECKLIST.
    gatewayChecklist: jsonb('gateway_checklist').$type<{ key: string; label: string; kind: string }[]>(),
    // DIPLOMA | STANDARD (APPR_PROGRAMME_TYPES).
    type: varchar().default('DIPLOMA').notNull(),
    // Stored on the diploma; points at its Standard (same org/level, ACTIVE). Several diplomas may share one Standard.
    pairedProgrammeId: uuid('paired_programme_id'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_programme_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_programme_created_by_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.pairedProgrammeId],
      foreignColumns: [table.id],
      name: 'appr_programme_paired_programme_id_fkey'
    }).onDelete('set null'),
    index('idx_appr_programme_paired').on(table.pairedProgrammeId),
    index('idx_appr_programme_org').on(table.organizationId)
  ]
);

export const apprQualification = pgTable(
  'appr_qualification',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id').notNull(),
    title: varchar().notNull(),
    reference: varchar(),
    awardingBody: varchar('awarding_body'),
    level: varchar(),
    sort: integer().default(0).notNull(),
    // Id in the system it was imported from (e.g. Skills Portfolio) so re-imports update instead of duplicating.
    externalRef: varchar('external_ref'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_qualification_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programmeId],
      foreignColumns: [apprProgramme.id],
      name: 'appr_qualification_programme_id_fkey'
    }).onDelete('cascade'),
    index('idx_appr_qualification_programme').on(table.programmeId)
  ]
);

export const apprUnit = pgTable(
  'appr_unit',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    qualificationId: uuid('qualification_id').notNull(),
    code: varchar(),
    title: varchar().notNull(),
    sort: integer().default(0).notNull(),
    // Guided learning hours — stored for later (GLH progress is not built yet).
    glh: integer(),
    externalRef: varchar('external_ref'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.qualificationId],
      foreignColumns: [apprQualification.id],
      name: 'appr_unit_qualification_id_fkey'
    }).onDelete('cascade'),
    index('idx_appr_unit_qualification').on(table.qualificationId)
  ]
);

export const apprCriterion = pgTable(
  'appr_criterion',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    unitId: uuid('unit_id').notNull(),
    code: varchar().notNull(),
    text: text().notNull(),
    // Heading the criterion is grouped under in the unit, e.g. "Performance Criteria".
    groupLabel: varchar('group_label'),
    requiredCount: integer('required_count').default(1).notNull(),
    sort: integer().default(0).notNull(),
    externalRef: varchar('external_ref'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.unitId],
      foreignColumns: [apprUnit.id],
      name: 'appr_criterion_unit_id_fkey'
    }).onDelete('cascade'),
    index('idx_appr_criterion_unit').on(table.unitId)
  ]
);

// One learner on one apprenticeship programme. learner_id is profile.id. The cache columns are written ONLY by the
// recompute service and hold only values that change when someone acts (actual %, OTJ minutes, counts). Expected %
// and RAG status depend on today's date, so they are computed on read from the rules module — never stored stale.
export const apprEnrolment = pgTable(
  'appr_enrolment',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    startDate: date('start_date', { mode: 'string' }),
    plannedEndDate: date('planned_end_date', { mode: 'string' }),
    achievedAt: timestamp('achieved_at', { withTimezone: true, mode: 'string' }),
    contractedHoursWeek: doublePrecision('contracted_hours_week'),
    otjTargetMinutesOverride: integer('otj_target_minutes_override'),
    // Set on the COMPONENT of a linked Diploma/Standard pair; points at the carrier. NULL = standalone or carrier.
    primaryEnrolmentId: uuid('primary_enrolment_id'),
    // ── withdrawn (Deploy 5). withdrawn_at set = this enrolment is withdrawn (units frozen, out of roll-up / gateway). ──
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true, mode: 'string' }),
    withdrawnBy: uuid('withdrawn_by'),
    withdrawalReason: text('withdrawal_reason'),
    // ── gateway / EPA (round 2). gateway_items = manual checklist ticks {key: {done, by, at, note}}; auto items are
    // computed on read. gateway_passed_* locks the checklist; epa_result + date set achieved_at. ──
    gatewayItems: jsonb('gateway_items')
      .default({})
      .$type<Record<string, { done: boolean; by?: string | null; at?: string | null; note?: string | null }>>()
      .notNull(),
    gatewayReadyNotifiedAt: timestamp('gateway_ready_notified_at', { withTimezone: true, mode: 'string' }),
    gatewayPassedAt: timestamp('gateway_passed_at', { withTimezone: true, mode: 'string' }),
    gatewayPassedBy: uuid('gateway_passed_by'),
    epaBookedDate: date('epa_booked_date', { mode: 'string' }),
    epaResult: varchar('epa_result'),
    epaResultDate: date('epa_result_date', { mode: 'string' }),
    // ── cache (recompute service only) ──
    actualPct: integer('actual_pct'),
    otjMinutes: integer('otj_minutes').default(0).notNull(),
    // GLH done = GLH of completed units + staff-logged minutes (appr_glh_log).
    glhMinutes: integer('glh_minutes').default(0).notNull(),
    submittedCount: integer('submitted_count').default(0).notNull(),
    acceptedCount: integer('accepted_count').default(0).notNull(),
    referredCount: integer('referred_count').default(0).notNull(),
    recomputedAt: timestamp('recomputed_at', { withTimezone: true, mode: 'string' }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_enrolment_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programmeId],
      foreignColumns: [apprProgramme.id],
      name: 'appr_enrolment_programme_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'appr_enrolment_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_enrolment_created_by_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.primaryEnrolmentId],
      foreignColumns: [table.id],
      name: 'appr_enrolment_primary_enrolment_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.withdrawnBy],
      foreignColumns: [profile.id],
      name: 'appr_enrolment_withdrawn_by_fkey'
    }).onDelete('set null'),
    unique('appr_enrolment_programme_learner_unique').on(table.programmeId, table.learnerId),
    uniqueIndex('appr_enrolment_primary_unique')
      .on(table.primaryEnrolmentId)
      .where(sql`${table.primaryEnrolmentId} IS NOT NULL`),
    index('idx_appr_enrolment_org').on(table.organizationId),
    index('idx_appr_enrolment_learner').on(table.learnerId)
  ]
);

// Per-learner unit dates (set by tutor/admin) + per-unit actual % cache (expected/status computed on read).
export const apprEnrolmentUnit = pgTable(
  'appr_enrolment_unit',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    startDate: date('start_date', { mode: 'string' }),
    targetDate: date('target_date', { mode: 'string' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    actualPct: integer('actual_pct')
  },
  (table) => [
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_enrolment_unit_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.unitId],
      foreignColumns: [apprUnit.id],
      name: 'appr_enrolment_unit_unit_id_fkey'
    }).onDelete('cascade'),
    unique('appr_enrolment_unit_unique').on(table.enrolmentId, table.unitId),
    index('idx_appr_enrolment_unit_unit').on(table.unitId)
  ]
);

// A piece of evidence. Files live in the private documents bucket under
// apprenticeship/{programmeId}/{learnerId}/{evidenceId}/…; status is an ApprEvidenceStatus value.
export const apprEvidence = pgTable(
  'appr_evidence',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    title: varchar({ length: 50 }).notNull(),
    details: text().notNull(),
    typeKey: varchar('type_key').notNull(),
    minutes: integer().default(0).notNull(),
    includeOtj: boolean('include_otj').default(false).notNull(),
    status: varchar().default('SUBMITTED').notNull(),
    files: jsonb()
      .default([])
      .$type<{ key: string; name: string; size?: number; type?: string; uploadedBy?: string; uploadedAt?: string }[]>()
      .notNull(),
    // Reviewer feedback files (marked-up work etc.). Same shape as files.
    feedbackFiles: jsonb('feedback_files')
      .default([])
      .$type<{ key: string; name: string; size?: number; type?: string; uploadedBy?: string; uploadedAt?: string }[]>()
      .notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'string' }),
    // The task this evidence answers (appr_task.id), if any. No FK (appr_task is declared later); the task service
    // nulls it when a task is deleted and validates it belongs to the same learner + programme on write.
    taskId: uuid('task_id'),
    // The workbook (appr_resource.id) this evidence completes, if any. FK set null; the API validates it belongs to
    // the learner's programme(s) and is a WORKBOOK.
    resourceId: uuid('resource_id').references((): AnyPgColumn => apprResource.id, { onDelete: 'set null' })
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_evidence_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programmeId],
      foreignColumns: [apprProgramme.id],
      name: 'appr_evidence_programme_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'appr_evidence_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_evidence_created_by_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.reviewedBy],
      foreignColumns: [profile.id],
      name: 'appr_evidence_reviewed_by_fkey'
    }).onDelete('set null'),
    index('idx_appr_evidence_learner_programme_status').on(table.learnerId, table.programmeId, table.status),
    index('idx_appr_evidence_task').on(table.taskId),
    index('idx_appr_evidence_resource').on(table.resourceId),
    index('idx_appr_evidence_org_status_created').on(table.organizationId, table.status, table.createdAt),
    index('idx_appr_evidence_programme').on(table.programmeId),
    index('idx_appr_evidence_reviewed_by').on(table.reviewedBy),
    index('idx_appr_evidence_created_by').on(table.createdBy)
  ]
);

// Evidence ↔ criterion mapping. source = who ticked it (LEARNER proposal or STAFF); a review replaces the set.
export const apprEvidenceCriterion = pgTable(
  'appr_evidence_criterion',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    evidenceId: uuid('evidence_id').notNull(),
    criterionId: uuid('criterion_id').notNull(),
    source: varchar().default('LEARNER').notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.evidenceId],
      foreignColumns: [apprEvidence.id],
      name: 'appr_evidence_criterion_evidence_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.criterionId],
      foreignColumns: [apprCriterion.id],
      name: 'appr_evidence_criterion_criterion_id_fkey'
    }).onDelete('cascade'),
    unique('appr_evidence_criterion_unique').on(table.evidenceId, table.criterionId),
    index('idx_appr_evidence_criterion_criterion').on(table.criterionId)
  ]
);

// The visible trail on a piece of evidence: AUDIT notes are written by the system on every change (who, what,
// status at the time); GENERAL notes are comments. Never edited or deleted.
export const apprEvidenceNote = pgTable(
  'appr_evidence_note',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    evidenceId: uuid('evidence_id').notNull(),
    authorId: uuid('author_id'),
    kind: varchar().default('GENERAL').notNull(),
    body: text().notNull(),
    statusAtTime: varchar('status_at_time'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.evidenceId],
      foreignColumns: [apprEvidence.id],
      name: 'appr_evidence_note_evidence_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.authorId],
      foreignColumns: [profile.id],
      name: 'appr_evidence_note_author_id_fkey'
    }).onDelete('set null'),
    index('idx_appr_evidence_note_evidence').on(table.evidenceId)
  ]
);

// Per-org evidence types (seeded from APPR_DEFAULT_EVIDENCE_TYPES). Hidden types stay valid on old evidence.
export const apprEvidenceType = pgTable(
  'appr_evidence_type',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    key: varchar().notNull(),
    label: varchar().notNull(),
    active: boolean().default(true).notNull(),
    sort: integer().default(0).notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_evidence_type_organization_id_fkey'
    }).onDelete('cascade'),
    unique('appr_evidence_type_org_key_unique').on(table.organizationId, table.key)
  ]
);

// Per-org apprenticeship rules (defaults: APPR_DEFAULT_SETTINGS). One row per org, created on first save.
export const apprSettings = pgTable(
  'appr_settings',
  {
    organizationId: uuid('organization_id').primaryKey().notNull(),
    concernGapPct: integer('concern_gap_pct').default(15).notNull(),
    otjFactor: doublePrecision('otj_factor').default(0.2).notNull(),
    otjWeeklyCapHours: doublePrecision('otj_weekly_cap_hours').default(30).notNull(),
    iqaTargetPct: integer('iqa_target_pct').default(10).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_settings_organization_id_fkey'
    }).onDelete('cascade')
  ]
);

// ── Gecko Apprenticeships round 2 (docs/APPRENTICESHIP.md): upload tracking, task plans + tasks, progress reviews ──

type ApprFile = { key: string; name: string; size?: number; type?: string; uploadedBy?: string; uploadedAt?: string };

// One row per presigned evidence/task upload key, so files from abandoned forms (or dropped from an evidence) can be
// deleted from storage by the daily maintenance job. attached_at = saved on a record; removed_at = dropped later.
export const apprUpload = pgTable(
  'appr_upload',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    learnerId: uuid('learner_id'),
    ownerId: uuid('owner_id'),
    key: varchar().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    attachedAt: timestamp('attached_at', { withTimezone: true, mode: 'string' }),
    removedAt: timestamp('removed_at', { withTimezone: true, mode: 'string' })
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_upload_organization_id_fkey'
    }).onDelete('cascade'),
    unique('appr_upload_key_unique').on(table.key),
    index('idx_appr_upload_pending').on(table.attachedAt, table.createdAt),
    index('idx_appr_upload_removed').on(table.removedAt)
  ]
);

// A reusable task plan for a programme (template). Items become learner tasks when the plan is assigned; due date =
// learner start date + month_offset months. Assignable only between valid_from and valid_to (either may be open).
export const apprTaskPlan = pgTable(
  'appr_task_plan',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id').notNull(),
    title: varchar({ length: 256 }).notNull(),
    validFrom: date('valid_from', { mode: 'string' }),
    validTo: date('valid_to', { mode: 'string' }),
    files: jsonb().default([]).$type<ApprFile[]>().notNull(),
    status: varchar().default('ACTIVE').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_task_plan_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programmeId],
      foreignColumns: [apprProgramme.id],
      name: 'appr_task_plan_programme_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_task_plan_created_by_fkey'
    }).onDelete('set null'),
    index('idx_appr_task_plan_programme').on(table.programmeId)
  ]
);

export const apprTaskPlanItem = pgTable(
  'appr_task_plan_item',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    planId: uuid('plan_id').notNull(),
    title: varchar({ length: 256 }).notNull(),
    details: text().default('').notNull(),
    typeKey: varchar('type_key').notNull(),
    sequence: integer().default(0).notNull(),
    monthOffset: integer('month_offset').default(0).notNull(),
    expectedMinutes: integer('expected_minutes').default(0).notNull(),
    files: jsonb().default([]).$type<ApprFile[]>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.planId],
      foreignColumns: [apprTaskPlan.id],
      name: 'appr_task_plan_item_plan_id_fkey'
    }).onDelete('cascade'),
    index('idx_appr_task_plan_item_plan').on(table.planId)
  ]
);

export const apprTaskPlanItemCriterion = pgTable(
  'appr_task_plan_item_criterion',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    itemId: uuid('item_id').notNull(),
    criterionId: uuid('criterion_id').notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.itemId],
      foreignColumns: [apprTaskPlanItem.id],
      name: 'appr_task_plan_item_criterion_item_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.criterionId],
      foreignColumns: [apprCriterion.id],
      name: 'appr_task_plan_item_criterion_criterion_id_fkey'
    }).onDelete('cascade'),
    unique('appr_task_plan_item_criterion_unique').on(table.itemId, table.criterionId)
  ]
);

// A learner's task — from a plan item (plan_id + plan_item_id set) or individual (both null). status is a cache kept
// in step with the latest linked evidence (PLANNED → SUBMITTED / REFERRED → COMPLETE); "overdue" is computed on read.
export const apprTask = pgTable(
  'appr_task',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id').notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    planId: uuid('plan_id'),
    planItemId: uuid('plan_item_id'),
    title: varchar({ length: 256 }).notNull(),
    details: text().default('').notNull(),
    typeKey: varchar('type_key').notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    expectedMinutes: integer('expected_minutes').default(0).notNull(),
    files: jsonb().default([]).$type<ApprFile[]>().notNull(),
    status: varchar().default('PLANNED').notNull(),
    dueManual: boolean('due_manual').default(false).notNull(),
    overdueNotifiedAt: timestamp('overdue_notified_at', { withTimezone: true, mode: 'string' }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_task_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_task_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.planId],
      foreignColumns: [apprTaskPlan.id],
      name: 'appr_task_plan_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.planItemId],
      foreignColumns: [apprTaskPlanItem.id],
      name: 'appr_task_plan_item_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_task_created_by_fkey'
    }).onDelete('set null'),
    unique('appr_task_enrolment_plan_item_unique').on(table.enrolmentId, table.planItemId),
    index('idx_appr_task_enrolment').on(table.enrolmentId),
    index('idx_appr_task_org_due').on(table.organizationId, table.status, table.dueDate),
    index('idx_appr_task_plan').on(table.planId),
    index('idx_appr_task_plan_item').on(table.planItemId)
  ]
);

export const apprTaskCriterion = pgTable(
  'appr_task_criterion',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    taskId: uuid('task_id').notNull(),
    criterionId: uuid('criterion_id').notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.taskId],
      foreignColumns: [apprTask.id],
      name: 'appr_task_criterion_task_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.criterionId],
      foreignColumns: [apprCriterion.id],
      name: 'appr_task_criterion_criterion_id_fkey'
    }).onDelete('cascade'),
    unique('appr_task_criterion_unique').on(table.taskId, table.criterionId),
    index('idx_appr_task_criterion_criterion').on(table.criterionId)
  ]
);

// A progress review (every programme.review_interval_weeks). status: SCHEDULED → DRAFT → AWAITING_SIGNATURES →
// COMPLETE (locked; next review scheduled) or CANCELLED. snapshot = progress at completion. The employer signature is
// recorded by staff (name + time) until employer access exists (docs/APPRENTICESHIP-EMPLOYER.md).
export const apprReview = pgTable(
  'appr_review',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    scheduledDate: date('scheduled_date', { mode: 'string' }).notNull(),
    heldDate: date('held_date', { mode: 'string' }),
    status: varchar().default('SCHEDULED').notNull(),
    snapshot: jsonb().$type<Record<string, unknown>>(),
    progressSummary: text('progress_summary'),
    targets: jsonb().default([]).$type<{ text: string; due?: string | null }[]>().notNull(),
    files: jsonb().default([]).$type<ApprFile[]>().notNull(),
    tutorComment: text('tutor_comment'),
    learnerComment: text('learner_comment'),
    employerComment: text('employer_comment'),
    tutorSignedName: varchar('tutor_signed_name'),
    tutorSignedAt: timestamp('tutor_signed_at', { withTimezone: true, mode: 'string' }),
    tutorSignedBy: uuid('tutor_signed_by'),
    learnerSignedName: varchar('learner_signed_name'),
    learnerSignedAt: timestamp('learner_signed_at', { withTimezone: true, mode: 'string' }),
    employerSignedName: varchar('employer_signed_name'),
    employerSignedAt: timestamp('employer_signed_at', { withTimezone: true, mode: 'string' }),
    employerRecordedBy: uuid('employer_recorded_by'),
    nextReviewDate: date('next_review_date', { mode: 'string' }),
    dueNotifiedAt: timestamp('due_notified_at', { withTimezone: true, mode: 'string' }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_review_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_review_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_review_created_by_fkey'
    }).onDelete('set null'),
    index('idx_appr_review_enrolment').on(table.enrolmentId),
    index('idx_appr_review_org_status_date').on(table.organizationId, table.status, table.scheduledDate)
  ]
);

// Extra guided learning hours logged by staff for an apprentice (workshops, sessions). GLH done = GLH of completed
// units + these minutes, cached on appr_enrolment.glh_minutes by the recompute service.
export const apprGlhLog = pgTable(
  'appr_glh_log',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    minutes: integer().notNull(),
    logDate: date('log_date', { mode: 'string' }).notNull(),
    note: text(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_glh_log_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_glh_log_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_glh_log_created_by_fkey'
    }).onDelete('set null'),
    index('idx_appr_glh_log_enrolment').on(table.enrolmentId)
  ]
);

// Programme-level tutor assignment (like a course's tutors): an assigned TUTOR may see and mark every enrolment of the
// programme. The learner's NAMED tutor stays the tutor_allocation pair (alerts + review sign-off go to named tutors).
export const apprProgrammeTutor = pgTable(
  'appr_programme_tutor',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id').notNull(),
    tutorId: uuid('tutor_id').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_programme_tutor_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programmeId],
      foreignColumns: [apprProgramme.id],
      name: 'appr_programme_tutor_programme_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tutorId],
      foreignColumns: [profile.id],
      name: 'appr_programme_tutor_tutor_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_programme_tutor_created_by_fkey'
    }).onDelete('set null'),
    unique('appr_programme_tutor_unique').on(table.programmeId, table.tutorId),
    index('idx_appr_programme_tutor_tutor').on(table.tutorId)
  ]
);

// Onboarding documents an apprentice uploads after receiving their login (photo ID, NI proof, signed agreement…).
// Types are org-configurable (programme_id null = every programme); a type in use is deactivated, never deleted.
export const apprOnboardingDocType = pgTable(
  'appr_onboarding_doc_type',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id'),
    label: varchar({ length: 120 }).notNull(),
    description: text(),
    required: boolean().default(true).notNull(),
    allowNotHeld: boolean('allow_not_held').default(false).notNull(),
    sequence: integer().default(0).notNull(),
    active: boolean().default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_onboarding_doc_type_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programmeId],
      foreignColumns: [apprProgramme.id],
      name: 'appr_onboarding_doc_type_programme_id_fkey'
    }).onDelete('cascade'),
    index('idx_appr_onboarding_doc_type_org').on(table.organizationId, table.sequence)
  ]
);

// One upload slot per (enrolment, document type). Status SUBMITTED|APPROVED|REJECTED; not_held = the learner
// declared they do not hold the document (only where the type allows it), reviewed like an upload.
export const apprOnboardingDoc = pgTable(
  'appr_onboarding_doc',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    docTypeId: uuid('doc_type_id').notNull(),
    files: jsonb().default([]).$type<ApprFile[]>().notNull(),
    notHeld: boolean('not_held').default(false).notNull(),
    learnerNote: text('learner_note'),
    status: varchar().default('SUBMITTED').notNull(),
    reviewNote: text('review_note'),
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'string' }),
    submittedBy: uuid('submitted_by'),
    submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_onboarding_doc_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_onboarding_doc_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'appr_onboarding_doc_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.docTypeId],
      foreignColumns: [apprOnboardingDocType.id],
      name: 'appr_onboarding_doc_doc_type_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.reviewedBy],
      foreignColumns: [profile.id],
      name: 'appr_onboarding_doc_reviewed_by_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.submittedBy],
      foreignColumns: [profile.id],
      name: 'appr_onboarding_doc_submitted_by_fkey'
    }).onDelete('set null'),
    unique('appr_onboarding_doc_unique').on(table.enrolmentId, table.docTypeId),
    index('idx_appr_onboarding_doc_org_status').on(table.organizationId, table.status)
  ]
);

// ── Round 2 Deploy 3: IQA sampling ──

// One IQA sample per piece of evidence. assessor = who accepted the evidence at sampling time (appr_evidence.reviewed_by).
// outcome PENDING|AGREE|DISAGREE; a DISAGREE never changes the evidence status (an admin may refer it separately).
// The assessor acknowledges the feedback (acknowledged_at). Unit coverage is derived via the evidence's criteria.
export const apprIqaSample = pgTable(
  'appr_iqa_sample',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    evidenceId: uuid('evidence_id').notNull(),
    assessorId: uuid('assessor_id'),
    sampledBy: uuid('sampled_by'),
    outcome: varchar().default('PENDING').notNull(),
    feedback: text(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'string' }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_iqa_sample_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_iqa_sample_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.evidenceId],
      foreignColumns: [apprEvidence.id],
      name: 'appr_iqa_sample_evidence_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.assessorId],
      foreignColumns: [profile.id],
      name: 'appr_iqa_sample_assessor_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.sampledBy],
      foreignColumns: [profile.id],
      name: 'appr_iqa_sample_sampled_by_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.decidedBy],
      foreignColumns: [profile.id],
      name: 'appr_iqa_sample_decided_by_fkey'
    }).onDelete('set null'),
    unique('appr_iqa_sample_evidence_unique').on(table.evidenceId),
    index('idx_appr_iqa_sample_org_outcome').on(table.organizationId, table.outcome),
    index('idx_appr_iqa_sample_assessor').on(table.assessorId)
  ]
);

// ── Apprenticeship Standard: off-the-job training log ──
// Learner-entered OTJ entries, always carried by the enrolment. status SUBMITTED|VALIDATED|REJECTED; only VALIDATED
// entries with is_otj = true count towards OTJ hours. minutes 1..100000 is enforced by the API validators.
export const apprOtjLog = pgTable(
  'appr_otj_log',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    title: varchar({ length: 120 }).notNull(),
    details: text().default('').notNull(),
    logDate: date('log_date', { mode: 'string' }).notNull(),
    minutes: integer().notNull(),
    isOtj: boolean('is_otj').default(true).notNull(),
    status: varchar().default('SUBMITTED').notNull(),
    reviewNote: text('review_note'),
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'string' }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_otj_log_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_otj_log_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'appr_otj_log_learner_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.reviewedBy],
      foreignColumns: [profile.id],
      name: 'appr_otj_log_reviewed_by_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_otj_log_created_by_fkey'
    }).onDelete('set null'),
    index('idx_appr_otj_log_enrolment_status').on(table.enrolmentId, table.status),
    index('idx_appr_otj_log_org_status').on(table.organizationId, table.status, table.createdAt),
    index('idx_appr_otj_log_learner').on(table.learnerId)
  ]
);

// ── Apprenticeship Standard: resources (learning resources + workbooks) ──
// Staff-uploaded files attached to a programme (unit_id null = programme-wide "General") or one unit.
// kind LEARNING (view-only for learners; pdf/docx) | WORKBOOK (downloadable; completed copy is uploaded as evidence).
// file = { key, name, size, type } in the private documents bucket under apprenticeship/resources/{programmeId}/{resourceId}/…
// status ACTIVE | ARCHIVED (archived is hidden from learners, existing evidence links keep working).
// version is bumped when the file is replaced (learners see an "Updated" badge).
export const apprResource = pgTable(
  'appr_resource',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    organizationId: uuid('organization_id').notNull(),
    programmeId: uuid('programme_id').notNull(),
    unitId: uuid('unit_id'),
    kind: varchar().notNull(),
    title: varchar({ length: 256 }).notNull(),
    description: text().default('').notNull(),
    file: jsonb().$type<{ key: string; name: string; size: number; type: string }>().notNull(),
    version: integer().default(1).notNull(),
    sort: integer().default(0).notNull(),
    status: varchar().default('ACTIVE').notNull(),
    evidenceTypeKey: varchar('evidence_type_key'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [organization.id],
      name: 'appr_resource_organization_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.programmeId],
      foreignColumns: [apprProgramme.id],
      name: 'appr_resource_programme_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.unitId],
      foreignColumns: [apprUnit.id],
      name: 'appr_resource_unit_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [profile.id],
      name: 'appr_resource_created_by_fkey'
    }).onDelete('set null'),
    index('idx_appr_resource_programme_status').on(table.programmeId, table.status),
    index('idx_appr_resource_unit').on(table.unitId),
    index('idx_appr_resource_org').on(table.organizationId)
  ]
);

// Suggested (non-binding) criteria for a resource; pre-ticked on the evidence form, editable by the learner.
export const apprResourceCriterion = pgTable(
  'appr_resource_criterion',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    resourceId: uuid('resource_id').notNull(),
    criterionId: uuid('criterion_id').notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.resourceId],
      foreignColumns: [apprResource.id],
      name: 'appr_resource_criterion_resource_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.criterionId],
      foreignColumns: [apprCriterion.id],
      name: 'appr_resource_criterion_criterion_id_fkey'
    }).onDelete('cascade'),
    unique('appr_resource_criterion_unique').on(table.resourceId, table.criterionId),
    index('idx_appr_resource_criterion_criterion').on(table.criterionId)
  ]
);

// Per learner enrolment activity on a resource (first view, downloads, last version seen).
export const apprResourceActivity = pgTable(
  'appr_resource_activity',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    resourceId: uuid('resource_id').notNull(),
    enrolmentId: uuid('enrolment_id').notNull(),
    learnerId: uuid('learner_id').notNull(),
    firstViewedAt: timestamp('first_viewed_at', { withTimezone: true, mode: 'string' }),
    firstDownloadedAt: timestamp('first_downloaded_at', { withTimezone: true, mode: 'string' }),
    lastDownloadedAt: timestamp('last_downloaded_at', { withTimezone: true, mode: 'string' }),
    downloadCount: integer('download_count').default(0).notNull(),
    lastVersion: integer('last_version').default(1).notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.resourceId],
      foreignColumns: [apprResource.id],
      name: 'appr_resource_activity_resource_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.enrolmentId],
      foreignColumns: [apprEnrolment.id],
      name: 'appr_resource_activity_enrolment_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.learnerId],
      foreignColumns: [profile.id],
      name: 'appr_resource_activity_learner_id_fkey'
    }).onDelete('cascade'),
    unique('appr_resource_activity_unique').on(table.resourceId, table.enrolmentId),
    index('idx_appr_resource_activity_learner').on(table.learnerId),
    index('idx_appr_resource_activity_enrolment').on(table.enrolmentId)
  ]
);
