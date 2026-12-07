# ACCESS.md — access-control inventory & target matrix (Phase 1 spec)

The spec that Phase 1 Steps 2–8 implement and test against. Part 1 is the **target**
(role model + ownership). Part 2 is the **current reality** (how authz works today).
Part 3 is the **inventory** (every dashboard route + API endpoint, its current guard,
its target access). Part 4 is **known gaps**. Part 5 is the **decision log** + Phase-1
delta. Compiled 2026-08-12 from a 3-agent code sweep of the actual repo; every "current
guard" is code-traced (spot-checks in §6).

Scope fence: this is inventory + target only. No allocation table/caseload (Phase 3),
registration approval (Phase 7), reports (Phase 5), authoring (Phase 2), assessment (never).

---

## 1. Target role model (verbatim)

| Role | Home | Can | Cannot |
|---|---|---|---|
| **Learner** | Own courses & progress | Access own course content, upload coursework, read own results + feedback, message tutor | See anyone else's work; any marking/admin/staff screen |
| **Tutor** | Caseload (Phase 3) | See allocated learners' uploads; record result + feedback | Open a non-allocated learner; author courses; approve registrations; user management |
| **Manager** | Provider-wide (Phase 5) | Reports, allocate tutors↔learners, approve registrations, see completions (features arrive in later phases) | System config, integrations, user management |
| **Admin** | Everything | All the above + author courses, manage users, config, integrations | — |

### Ownership rules

- **Learner → self only.**
- **Tutor → allocated learners.** The allocation table arrives in Phase 3; **the predicate
  must exist now and deny until then** (a tutor can reach no learner's individual data in
  Phase 1 beyond what allocation will later grant).
- **Manager → provider-wide read** for its features as they arrive; **never** config or user
  management.
- **Admin → all.**
- **Anonymous → login only.**
- **Deny-by-default everywhere authenticated.** Knowing a URL or an object id must never, by
  itself, grant access.

### Role mapping (current → target)

| Target | Current ClassroomIO | id |
|---|---|---|
| Admin | ADMIN | 1 |
| Tutor | TUTOR | 2 |
| Learner | STUDENT | 3 |
| **Manager** | **does not exist** | **(new, Phase 1 schema)** |

---

## 1.2 Registration model — CLOSED / provision-only (Step 6)

**PearlLMS is a closed system: there is no public self-registration or org self-onboarding
anywhere.** An account comes into existence ONLY through staff provisioning (Step 7 — Better Auth
`admin.createUser` and/or a staff-created roster row linked on first sign-in). Provisioned users
sign in, sign out, and reset their passwords normally. Verified live (unauthenticated sign-up →
`EMAIL_AND_PASSWORD_SIGN_UP_IS_NOT_ENABLED`; anonymous → 404; social → `SOCIAL_AUTH_NOT_ENABLED`;
learner sign-in → 200; password-reset request → 200; org create → 403; DB unchanged).

**DISABLED (was a public creation path):**
- `POST /api/auth/sign-up/email` — Better Auth `emailAndPassword.disableSignUp: true`
  (`packages/db/src/auth/email-password.ts`).
- Google OAuth auto-create — `socialProviders.google` removed (`packages/db/src/auth.ts`);
  `/api/auth/sign-in/social` → not enabled. Google button removed from `auth-ui.svelte`.
- `POST /api/auth/sign-in/anonymous` — `anonymous()` plugin removed (`auth.ts`) → 404.
- Org self-onboarding — `POST /onboarding/create-org` and `POST /organization` both funnel through
  `createOrganizationWithOwner`, which throws 403 on self-hosted once the singleton org exists.
  Dashboard `(auth)/onboarding` redirects to home for anyone who already has an org.
- Net-new membership self-join — `POST /organization/auto-join` refuses on self-hosted for a
  non-member (`services/organization/auto-join.ts`); the staff-provisioning link path (an
  email-only roster row linked on first sign-in) is preserved, and existing members get a no-op.
- Sign-up UI — `/signup` redirects (308) to `/login`; "Sign up" links removed from `auth-ui.svelte`,
  `Navigation/AuthButtons.svelte`, the org-site enroll page, and the two invite pages (invitees are
  provisioned → they log in).

**KEPT (provisioned users):** `sign-in/email`, `sign-out`, `request-password-reset` /
`reset-password`, `verify-email`, `change-email`, `login-link` (session for an existing user), and
Better Auth `admin.createUser` (the Step-7 provisioning door — unaffected by `disableSignUp`).

**Inert vectors (documented, not removed):** the `sso()` and `tokenExchange()` plugins remain
(the `/organization/sso` + `/organization/token-auth` routes import them) but cannot create
accounts — no provider or token-auth secret is configured (`organization_sso_config`,
`sso_provider`, `organization_token_auth` all empty). If those enterprise integrations are ever
enabled, their JIT account creation must be reviewed. The reusable `link-invite` self-accept
(`invite.ts`) still lets any authenticated user with the link self-join at its role — left for the
Phase-7 approval queue (ACCESS.md §4); it cannot create an account, only a membership for an
already-provisioned user.

---

## 1.3 Learner PII — Admin-only (Step 8)

Enrolment PII lives in its own 1:1 table **`learner_profile`** (schema.ts; `user_id` unique FK →
`profile.id`), deliberately separate from `profile` so it can never be joined into a general
serializer. Nine nullable fields: `date_of_birth`, `ni_number`, `gender`, `ethnicity`, `disability`,
`address`, `aeb_region`, `college_ref`, `notes`. **`ethnicity` and `disability` are special-category
data.**

**Decision (Phase 1): Admin read/write ONLY. Tutor, Manager and Learner get nothing — including a
learner's own record.** Least-privilege: this data exists so staff can administer learners and feeds
nothing else in the platform. The owner may widen access later per feature need (e.g. a tutor seeing
an allocated learner's basic details in Phase 3) — that is a future, explicit decision.

Enforcement: the only readers/writers are `GET`/`PUT /organization/users/:memberId/profile`
(both `requireAdmin`); there is no self-service endpoint. Edits are audited as **`profile.updated`**
with the **changed field NAMES only** (`metadata: { fields: [...] }`), never the values. PII never
appears in logs, audit metadata, non-admin responses, or non-admin client bundles.

## 2. Current authz model (how it works today)

**Session → user.**
- **API** (`apps/api/src/app.ts:67-104`): global middleware calls `auth.api.getSession()` and
  sets `c.get('user')`, `c.get('session')`, and `c.get('orgRoles')` = `{ [orgId]: roleId }`.
  `orgRoles` comes from Better Auth `customSession` (`packages/db/src/auth.ts:140-150`) →
  `getUserOrgRolesMap` (`packages/db/src/queries/organization/organization.ts:509-529`).
  _Updated (scalability Phase C): `customSession` runs on every get-session, so `orgRoles`/`status` are read fresh
  per request (ONE membership+status query, shared with `resolveActor` through a per-request AsyncLocalStorage memo —
  never cached across requests). The cookie cache (now 5 min) only covers the core user/session rows._
  _Originally audited as: cookie-cached (1h), a role change lagging up to 1h._
- **Dashboard** (`apps/dashboard/src/hooks.server.ts`): `getSessionState(cookies)` → tri-state
  `session | none | error` (4s timeout); `session` → `locals`, `error` → a 503 retry page (never a /login redirect).

**Where roles live (8 places; only 2 authoritative):**
1. `role` table (`schema.ts:1999`) — rows 1/2/3.
2. **`organizationmember.roleId`** (`schema.ts:1816`) — **authoritative org role**. No status column.
3. **`groupmember.roleId`** (`schema.ts:1258`) — **authoritative course/cohort role**.
4. `courseInvite.roleId` / 5. `organizationInvite` role / 6. `ROLE` constant (`roles.ts`).
7. Better Auth `user.role`/`banned`/`banReason`/`banExpires` (`schema.ts:88`) — **unused for authz**.
8. `profile.role` (varchar) + `profile.isRestricted` (`schema.ts:403,412`) — **loaded, never read**.

**No single resolver.** "Is caller org admin?" is implemented **4 different ways**
(`org-admin.ts` session-map, `org-admin-or-automation-key.ts` session-map,
`org-admin-or-api-key.ts` DB, `organization.ts` DB helper). "ADMIN-or-TUTOR" is spelled inline in
≥5 files. Course/cohort scope has **no shared resolver** — "find my member row by profileId, read
roleId" is duplicated in ~9 dashboard files. This is the ad-hoc sprawl Step 2 must collapse into
one server-side helper.

**No status / deactivation.** `organizationmember` has only `verified` (invite email, not access).
`profile.isRestricted` and `user.banned` exist but are **never checked** anywhere. **A deactivated
or banned user with a live session keeps passing every guard** (up to 30 days). Only org-wide switch
is `organization.readOnlyUntil` (`workspace-not-readonly.ts`, blocks mutations org-wide). Phase 1
must add per-user status + a live-session block.

**PII.** `profile` (`schema.ts:392`): `fullname, username, email, avatarUrl, telegramChatId, goal,
source, metadata, settings` (+ verification/locale/isRestricted). Today full profile rows (name +
email + avatar) reach **any TUTOR** via `getOrganizationAudience`/`getOrganizationTeam`
(`organization.ts:656,558`) and course/cohort people endpoints — **no field-level PII restriction**.
Phase 1 makes the PII table admin-only.

---

## 3. Route & endpoint inventory

Guard legend — **HOOKS**: dashboard session-existence gate only; **API**: authz delegated to the
backend (dashboard forwards the cookie + `cio-org-id` header from the URL slug); **CLIENT/none**:
no server guard, shell renders for any authed user; **PUBLIC**: intentionally anonymous;
**APIKEY**: server-to-server via `PRIVATE_SERVER_KEY`.

### 3a. Dashboard routes (`apps/dashboard/src/routes`)

> **Structural fact:** the dashboard performs **zero** role/ownership checks. `hooks.server.ts`
> gates on session existence only; everything else is delegated to the API. There are **no** form
> actions. Target for all authenticated rows below: a **server-side** role+ownership guard
> (Step 3), deny-by-default. Every route appears once.

| Route (group) | Purpose | Current guard | Target access | Gap? | Phase |
|---|---|---|---|---|---|
| _all routes_ (`hooks.server.ts`) | auth gate | HOOKS (session exists only) | — | unanchored public regexes; passes on stale cio cookie | 1 |
| `(auth)/login,signup,logout,forgot,reset,auth-failed,verify-email-error` | auth flows | PUBLIC | Anonymous | — | 0 |
| `(auth)/onboarding` | first-run org setup | HOOKS | Authed (any) | — | 0 |
| `/`, `/404`, `/csp-report`, `/invite/[hash]`, `/invite/link/[hash]` | home / public / invite preview | PUBLIC/APIKEY | Anonymous | — | 0 |
| `/api/polar/*` (buy-tokens, subscribe, portal, webhook) | billing | API + self-membership check (webhook: signature) | Admin (billing) | plan endpoints loose (see §4-I) | 5 |
| **`(app)/org/[slug]`** + `/dash /courses /cohorts /audience /audience/* /community* /api /mcp /media /tags /widgets /setup` | **org admin surface** (server loads → API) | API only; orgId trusted from slug | **Admin** (Manager read for reports later) | orgId not verified at SK layer; silent-empty on 403 | 1 (features 2/5) |
| `(app)/org/[slug]/settings/*` (org, teams, auth, auth/sso, token-auth, billing, domains, integrations, customize-lms, landingpage, notifications, workspaces, ai-credits, ai-tutor) | **config / user mgmt / integrations** | **CLIENT/none** (no server load) | **Admin only** | **URL renders shell for any authed user** | 1 |
| `(app)/org/[slug]/analytics, compliance, teams-overview, zapier, quiz, quiz/[slug]` | org admin views | CLIENT/none | Admin (Manager read later) | no server guard | 1 (features 5) |
| **`(app)/courses/[id]`** + `/analytics /marks /submissions /exercises/[exerciseId] /lessons/[lessonId] /people/[personId]` | **course admin/authoring + marking** | API only; courseId trusted | **Admin** (author); **Tutor** (marking, allocated only) | orgId/courseId unverified at SK; **marking has no allocation** | 1 (authoring 2) |
| `(app)/courses/[id]/settings, people, attendance, certificates, certificates/editor, compliance, landingpage, lessons, ai-tutor` | course admin | CLIENT/none | Admin (author) | no server guard | 1 (features 2) |
| **`(app)/cohorts/[id]`** + `/courses /newsfeed /people /settings` | cohort | CLIENT/none | Admin / Tutor(team) | no server guard | 1 (features 3/5) |
| **`(app)/lms`** + `/certificates /cohorts /community* /exercises /explore /mylearning /settings*` | **learner surface** | HOOKS + CLIENT | **Learner (self only)** | no server ownership guard | 1 |
| `(app)/home, widgets/[widgetId], widget-preview` | misc | HOOKS + CLIENT | Authed | — | 1 |
| `(org-site)/courses, course/[slug], course/[slug]/enroll, /lesson, /lesson/[itemSlug]` | **public org site** | PUBLIC/APIKEY | Anonymous | — | 0 |

### 3b. API endpoints (`apps/api/src/routes`)

> Grouped by router; every endpoint is represented. Middleware legend: **auth**=session;
> **orgMember/orgTeamMember/orgAdmin**=role vs the `cio-org-id` **header**; **courseMember/
> courseTeamMember**=role vs the path `:courseId`; **cohortMember/cohortTeamMember**=cohort role;
> **apiKey/automationKey**=machine. **Target** column states the PearlLMS role + ownership rule.

| Router / endpoints | Current guard | Target access | Gap? | Phase |
|---|---|---|---|---|
| `POST /api/auth/*` (Better Auth), sign-up→`signupGuard`; `GET /session` | Better Auth / inline | Anonymous→self | — | 0 |
| **/account** `GET /account`,`GET/PUT /account/profile`,`POST /view-as-student-token` | auth | Learner+ (self) | — | 1 |
| /account `/workspaces` (GET/POST/DELETE), `/usage` | auth+orgAdmin | **Admin** | — | 1 |
| **/course** `POST /course` (create) | auth+orgAdmin | **Admin** (author) | — | 2 |
| /course `GET /:courseId`, `/progress`, `/certification-evaluation`, `/download/*` | auth+courseMember | Learner(self)/Tutor(allocated)/Admin | ownership not enforced | 1 |
| /course `PUT/DELETE /:courseId`, `/analytics`, content/section reorder | auth+courseTeamMember | **Admin** (author) | cross-course IDOR on child ids (§4-B) | 2 |
| /course **`/mark`, `/mark/gradebook`** | auth+**courseMember** | **Tutor(allocated)/Admin** | **allows STUDENT to pull whole class** (§4) | 1 |
| /course **`/submission/for-grading` (GET), `/:submissionId` (PUT/DELETE), `/answer`, `/grades`** | auth+**courseTeamMember(:courseId)** | **Tutor(allocated)/Admin, own submission's course** | **cross-course IDOR — service ignores courseId** (§4-A) | 1 |
| /course `/exercise/*` (read/write/submission/video) | auth/authOrAutomationKey + courseMember/courseTeamMember | Learner(self)/Admin(author) | child-id IDOR (§4-B) | 2 |
| /course `/lesson/*`, `/lesson-language/*`, `/section/*`, `/newsfeed/*`, `/content/*` | auth+courseMember/courseTeamMember; comments→author guards | Learner(read)/Admin(author) | **lesson comment edit/delete has no author check**; child-id IDOR (§4-B) | 2 |
| /course **`/people` (GET/POST/PUT/DELETE), `/:memberId/reset-progress`, `/:userId/analytics`** | auth+**courseTeamMember** | **Admin** (roster/roles) | **TUTOR can add/promote to course-ADMIN incl self; roleId unconstrained** (§4) | 1 |
| /course `/attendance` (POST) | auth+courseMember | Tutor/Admin | student can upsert arbitrary body (§4-J) | 1 |
| /course `/compliance/*` | auth+courseTeamMember; `/learners/:profileId`→courseMember | Tutor(allocated)/Admin | `/learners/:profileId` any student (verify svc) | 1 |
| /course `/invite/*`, `/ai-tutor` | auth+courseTeamMember | Admin | — | 2 |
| /course **`/presign/{video,document}/{upload,download}`** | **auth only** | Learner(self)/Tutor(allocated)/Admin, scoped key | **any authed user mints URL for any key** (§4-H) | 1 |
| /course `GET /slug/:slug`, `/katex`, `payment-request` | PUBLIC | Anonymous | katex throws w/o query (§4-J) | 0 |
| **/cohort** `GET /` (list), `POST /` (create) | **auth only** (org from query/body) | Admin/Manager | **any authed user lists/creates in any org** (§4-D) | 1 |
| /cohort `/:cohortId` (GET/PUT/DELETE), members, courses, newsfeed, goals | auth+cohortMember/cohortTeamMember | Learner(self)/Tutor(team)/Admin | cross-cohort IDOR on feedId (§4-C) | 3/5 |
| /cohort `/enrolled`, `/my/goals` | auth (self) | Learner (self) | — | 1 |
| /cohort `/goals/overview` | auth+orgTeamMember (?organizationId) | Tutor/Admin/Manager | header-vs-query org (§4-F) | 5 |
| **/community** `GET /?orgId`, `/:slug`, `POST /`, comments, upvote | auth+orgMember (org from query/body) | Learner+ (own org) | **cross-org read via ?orgId; body author/org spoofing** (§4-F,G) | 1 |
| /community `PUT/DELETE /:id`, `DELETE /:id/comment` | author-or-team guards | author/Tutor/Admin | — | 1 |
| **/organization** `GET /`, `/first`, `/courses`, `/setup` | authOrApiKey / public | member / anonymous | `/setup` public | 1 |
| /organization `POST /auto-join` | auth (header org) | Learner (self join) | auto-join bypass (§4) | 7 |
| /organization `GET /team`, `/audience`, `/audience/:userId/analytics`, resend/revoke-invite | auth+**orgTeamMember** | **Admin** (user mgmt); Manager read (later) | **PII (name/email) visible to TUTOR** | 1 |
| /organization `POST /team/invite`, link-invite, `DELETE /team/:memberId`, `DELETE /audience/:memberId`, `PUT /` | auth+orgAdmin | **Admin** | — | 1 |
| /organization **`POST /audience/import`, `/assign-courses`** | auth+**orgTeamMember** (comment says admin) | **Admin** | **TUTOR can create members + mass-enrol** (§4) | 1 |
| /organization `GET /:orgId/exercises/lms` | auth + manual `getUserOrgRole(:orgId)` | member | — (done right) | 1 |
| /organization `POST/PUT /plan`, `/plan/cancel` | **authOrApiKey** (body subscriptionId) | **Admin** | **any authed user mutates billing** (§4-I) | 5 |
| /organization `/assets/*` (read + write/HLS/attach/detach) | auth+orgMember; export/transcript/delete→orgAdmin | Admin(author)/Manager | **write open to any org member incl students** (§4-J) | 2 |
| /organization `/automation/*`, `/course-import/*` | auth+orgAdmin / automationKey | **Admin** | — | 1 |
| /organization `/search`, `/widgets/*`, `/ai-tutor`, `/quiz/*`, `/member/email-notifications` | auth+orgTeamMember/orgMember/orgAdmin | Admin/Tutor/self | **quiz cross-org IDOR** (§4-E) | 1/2 |
| /organization/**sso**, /organization/**token-auth** | requireLicense + auth+orgAdmin | **Admin** (config) | — | 1 |
| /sso `/discover`, `/org/:orgId` | PUBLIC | Anonymous | — | 0 |
| **/dash** `/stats`, `/landing-stats`, `/country-breakdown`, `/course-funnel`, `/popular-types` | auth+orgMember (**?orgId**) | Manager/Admin read | **cross-org read via ?orgId** (§4-F) | 5 |
| /dash `/login-activity`, `/compliance-overview` | auth+orgAdmin (?orgId) | Admin/Manager | cross-org via ?orgId (§4-F) | 5 |
| /dash `/login-streak` | auth (self) | Learner (self) | — | 1 |
| /dash `POST /track` | PUBLIC | Anonymous | — | 0 |
| **/invite** pending/accept/preview/link | auth / apiKey (token-scoped) | token holder | link-invite anyone-with-URL (§4) | 7 |
| /domain `POST /` | auth+orgAdmin (header) | Admin | — | 1 |
| /hls, /transcripts `GET /:assetId/*` | **no auth**; inline HMAC cookie OR `orgRoles[asset.org]` | Learner(self)/member | dual-path check | 2 |
| /media `POST /image` | **auth only** | Learner+ (self) | any authed user uploads | 1 |
| /mail `POST /` | apiKey | machine | — | 0 |
| /jobs/* | auth+orgMember | member (own org) | — | 1 |
| /license `GET /features` | authOrApiKey | member | — (phone-home removed) | 0 |
| /unsplash `POST /` | PUBLIC | Anonymous | DoS surface (§4-J) | 0 |
| /widgets `GET /:publicKey/payload` | PUBLIC (rate) | Anonymous | — | 0 |
| /internal/* (cron: account/analytics/compliance) | apiKey | machine | — | 0 |
| /org-site/course, /org-site/og | PUBLIC | Anonymous | — | 0 |
| **/agent** status/upload/usage/chat/generate/summarize | auth+orgMember (+ inline team/conversation-owner checks) | Learner+ (self) / Admin | mostly ok; verify inline checks | 2 |
| /agent `/tutor-usage/:userId`, `/credits` | auth+orgAdmin | Admin | — | 1 |
| /agent `/credits/purchase` | **authOrApiKey** (body) | Admin/machine | any authed user records purchase (§4-I) | 5 |
| /public-api/v1/* (courses, audience) | automationKey + scopes | machine (org-scoped) | — | 0 |
| /admin/queues | dev open; prod HTTP Basic | Admin/ops | — | 0 |

---

## 4. Known gaps — where a URL or an id grants access it shouldn't

Every item below is code-traced. These are the ClassroomIO permission gaps Phase 1 must close
(not reproduce). File:line references from the sweep.

**Marking / submissions (the flagged area).**
- **A — cross-course IDOR on grading [CONFIRMED].** `PUT/DELETE /course/:courseId/submission/:submissionId`
  and `/answer`, `/grades` (`routes/course/submission.ts:31,49,59,77`) guard with
  `courseTeamMemberMiddleware` against the **path courseId**, but the services
  (`services/submission/submission.ts:756,815,853,914`) load `getSubmissionById(submissionId)` and
  **never compare `submission.courseId` to the path courseId**. A tutor/admin of any Course A can
  read/modify/grade/delete a Course B submission. **No allocation concept at all** — any course
  tutor can grade any learner in that course.
- **Gradebook allows students [CONFIRMED].** `GET /course/:courseId/mark/gradebook` and `/mark`
  (`routes/course/mark.ts:9,18`) use `courseMemberMiddleware` (STUDENT passes); the service returns
  the whole class unscoped (`services/mark/mark.ts:10-15`) — any enrolled learner pulls every
  learner's grades.

**Registration / roster / privilege escalation.**
- **`audience/import` + `assign-courses` mis-gated.** `routes/organization/organization.ts:711,741`
  are commented "admin" but guarded `orgTeamMemberMiddleware` — a TUTOR can create student members
  and mass-enrol.
- **course/people privilege escalation.** `routes/course/people.ts:51,80` (`POST /members`,
  `PUT /:memberId`) are `courseTeamMember`, and `roleId` is unconstrained
  (`validation/course/people.ts:17,25`) → a TUTOR can add or promote anyone (incl. self) to
  course-**ADMIN**.
- **Link-invite / auto-join.** `services/organization/invite.ts:565-608` — anyone with the URL joins
  at the invite's role, no email match, no approval. `services/organization/auto-join.ts:37-63` runs
  before disableSignup/inviteOnly and claims a pre-seeded elevated role. (Approval queue is Phase 7,
  but the loose join is a Phase-1 authz note.)

**Cross-tenant / cross-object IDOR (client-supplied id trusted).**
- **B — course child-object IDOR.** lesson/section/newsfeed/lesson-language/exercise mutations key on
  the child id, not the path courseId (`routes/course/lesson.ts:107,143,199,217`, `section.ts:52,71`,
  `newsfeed.ts:48,76,95,114`, `lesson-language.ts:29-117`, `exercise.ts:227`). **Lesson comment
  edit/delete (`lesson.ts:199,217`) has no author check at all.**
- **C — cohort newsfeed IDOR.** `cohort.ts:423,445,467` guard the path cohort but act on `feedId`.
- **D — cohort list/create unguarded [CONFIRMED].** `GET/POST /cohort` (`cohort.ts:103,117`) are
  `authMiddleware` only; org comes from query/body → any authed user lists/creates in any org.
- **E — quiz cross-org IDOR.** `/organization/:orgId/quiz` (`organization/quiz.ts`) guards on the
  **header** org, services key on `quizId`/path org → read/update/delete any quiz by id.
- **F — cross-org reads via `?orgId`.** `/dash/*` (`stats.ts:42,53,74,85,102,113,124`) and
  `/community?orgId` (`community.ts:35`) take the target org from the query while validating the
  **header** org → admin/member of A pulls B's data by pairing own header with B's `?orgId`.
- **G — community body spoofing.** `community.ts:70,120` accept `authorProfileId`/`organizationId`/
  `courseId`/`votes` from the body under orgMember(header) — post/comment as another profile.
- **H — presign object-key access [CONFIRMED].** `POST /course/presign/{video,document}/{upload,download}`
  (`presign.ts:57,100,143,181`) are **auth only** with client-supplied S3 keys — any authed user
  mints a download URL for, or writes to, any storage key.
- **I — billing without admin/tenant checks.** `POST/PUT /organization/plan`, `/plan/cancel`
  (`organization.ts:562,583,604`) and `POST /agent/credits/purchase` (`agent.ts:301`) are
  authOrApiKey with a body id — any authed user mutates billing.
- **J — role-scope / misc.** attendance upsert body-only (`attendance.ts:9`); asset write/HLS open to
  any org member incl students (`organization/assets.ts`); unauthenticated DoS surfaces
  (`unsplash.ts:16`, `payment-request.ts:18`).

**Dashboard-layer gaps.**
- **No server-side authz anywhere** — all admin `settings/*`, `analytics`, `compliance`,
  `cohorts/*`, and `courses/[id]/{settings,people,attendance,…}` pages have **no server load**; the
  admin shell renders for any authenticated user. Protection depends entirely on the client-side API
  calls the components make. Knowing the URL renders the page.
- **Unanchored public-route regexes** (`isPublicRoute`, `constants/routes.ts`) — `/courses`, `/reset`,
  `/forgot`, `/login`, etc. match as substrings anywhere in the path.
- **orgId trusted from slug**, cached in a non-httpOnly `cio_org_id_<slug>` cookie without verifying
  membership (`org/[slug]/+layout.server.ts`).
- Auth gate passes on mere presence of a cio cookie even when session resolution failed.
- On backend 403, most admin loads **silently return empty data** rather than deny (only `tags` and
  `widgets` redirect).

---

## 4.1 Step 4 — gap closure status (the central guard layer)

Step 4 added a central, deny-by-default guard layer built on the resolved `actor`
(`apps/api/src/middlewares/guards/` + pure predicates in `@cio/utils/auth` `ownership.ts`):
`requireActor / requireRole / requireAdmin / requireStaff / requireManagerOrAdmin /
requireAdminOrApiKey`, and ownership guards `requireSameOrg / requireSelfParam /
requireMarkingAccess / bindSubmissionToCourse`. Predicates: `isSelf`, `isAllocatedTutor`
(**denies until Phase 3** — the allocation seam), `canManageUsers`, `canAccessConfig`,
`isProviderWideReader`, `sameOrg`. Tests: `apps/api/src/__tests__/authz/` (guard-layer matrix +
ownership predicates + real-router wiring, written test-first — the mark wiring test was RED against
the pre-Step-4 guard and GREEN after).

| §4 gap | Status | Closing guard |
|---|---|---|
| **A** submission cross-course IDOR | **CLOSED** | `requireMarkingAccess` + `bindSubmissionToCourse` on every `/course/:courseId/submission/*` (loads the submission, 404 on course mismatch) |
| gradebook allows students | **CLOSED** | `/course/:courseId/mark`,`/mark/gradebook` → `requireMarkingAccess` (STUDENT removed; TUTOR allocation-denied → ADMIN-only in P1) |
| roster `audience/import`+`assign-courses` mis-gated | **CLOSED** | `requireAdmin` (was orgTeamMember) |
| **course/people** privilege escalation | **CLOSED** | all `/course/:courseId/members` ops → `requireAdmin` (a tutor can no longer add/promote to course-ADMIN) |
| **D** cohort list/create unguarded | **CLOSED** | `GET/POST /cohort` → `requireAdmin` (+`requireSameOrg` on the query) |
| **E** quiz cross-org IDOR | **CLOSED (org scope)** | `quizRouter.use(requireSameOrg({param:'orgId'}))` binds the path org to the actor. *Residual:* per-`quizId`→org bind is part of the deferred child-id binding (low risk; quizzes are not PII) |
| **F** cross-org via `?orgId` | **CLOSED** | `/dash/*` → `requireManagerOrAdmin`+`requireSameOrg`; `/community?orgId` → `requireSameOrg` (authz reads `actor.orgId`, not the query) |
| **G** community body spoofing | **CLOSED** | `POST /community` + comment now take author/org from the session (`user.id`, `orgId`), ignore body `authorProfileId`/`organizationId`/`votes` |
| **I** billing without admin | **CLOSED** | `/organization/plan*` + `/agent/credits/purchase` → `requireAdminOrApiKey()` (machine key path kept; any-authed-session path removed) |
| PII admin-only | **CLOSED** | `/organization/team`,`/audience`,`/audience/:userId/analytics`,resend/revoke-invite → `requireAdmin` (was orgTeamMember → PII reached TUTORs) |
| **J** attendance | **CLOSED** | `POST /course/:courseId/attendance` → `requireStaff` (students can no longer upsert) |
| **J** asset writes | **PARTIAL** | asset-authoring mutations (`POST /assets`, `PUT /:assetId`, `/thumbnail`, attach/detach) → `requireAdmin`. *Deferred to the Phase-2 authoring pass:* the HLS transcoding-pipeline endpoints + playback-cookie stay `orgMember` (part of the upload/playback flow; not safely unit-testable here) |
| **H** presign object-key access | **HARDENED, full bind DEFERRED** | presign → `requireActor()` (now deactivation-aware). A full per-key ownership bind is **not** cleanly possible today: keys are flat `nanoid()` capability tokens with no course scope, stored in submission-answer JSON (no indexed column), and the same endpoint serves both private coursework and shared lesson materials. Closing it properly needs course context threaded into the presign contract (a client-contract change) — tracked for a follow-up |
| **B/C** child-object IDOR (lesson/section/newsfeed/lesson-language/exercise/cohort-newsfeed child ids; lesson-comment author) | **DEFERRED (Phase-2 authoring)** | These live on Phase-2 authoring surfaces and are already guarded at the **path** course/cohort scope (team-member). The residual — re-binding a child id to its path parent — uses the pattern established by `bindSubmissionToCourse` and is scheduled with the Phase-2 authoring hardening |
| link-invite / auto-join loose join | **DEFERRED (Phase 7)** | approval queue is Phase 7 (noted in §4); the loose join is a Phase-7 authz item |
| Dashboard-layer gaps (no server authz, unanchored regexes, slug-trust, silent-empty) | **DEFERRED (dashboard pass)** | Step 4 is API enforcement (the true boundary). Dashboard-native server guards are a separate follow-up |

**Net:** every Phase-1-critical authz gap (cross-learner / cross-course / cross-org data exposure,
privilege escalation, PII leakage, billing) is closed by construction. The remaining items are
either lower-risk Phase-2 authoring integrity (child-id binding, asset pipeline), an architecturally
harder capability-URL problem (presign H, hardened), or explicitly later-phase (auto-join P7,
dashboard pass) — each documented above rather than silently dropped.

## 4.2 Phase 2 — Courses, authoring & content access (live from Phase 2)

Phase 2 builds course/unit authoring and the enrolment-bound content path on top of the Phase-1 guard
layer. The target access for these surfaces (see `docs/COURSE-MODEL.md` §5 for the entity mapping):

| Surface | Endpoints | Target access | Status |
|---|---|---|---|
| **Course authoring** (write) | `POST /course`; `PUT`/`DELETE /course/:courseId`; `PUT …/tags`; lesson + section + content CRUD/reorder; `POST`/`PUT …/lesson/:id/language` | **Admin only.** Tutor/Manager/Learner denied. | **CLOSED (Step 3)** — all writes → `requireAdmin`; gap G1 closed |
| **Course publish** | `PUT /course/:courseId` (`is_published`) | **Admin only** | **CLOSED (Step 3)** — `requireAdmin` |
| **Lesson/session content read** | `GET /course/:courseId/lesson/:lessonId`; `GET …/lesson/:lessonId/language[/:locale]` | **Enrolled learner OR any staff**; for a learner, **published courses only** (no draft leakage) | **CLOSED (Step 4)** — `requireCourseContentRead` (`canReadCourseContent`) on these reads; gap G2 closed |
| **Material download** | lesson-GET embedded presigned URLs; `POST /course/presign/{document,video}/download` | Enrolled-in-that-course learner **OR staff**; material keys bound to the course's current materials | **CLOSED (Step 4)** — `assertCourseMaterialDownloadAccess` (courseId + content-read + materials currency; no-courseId = staff-only); gap G3 / Phase-1 gap H closed |

**Landed in Step 2 (the predicate + config, not yet the route wiring):**
- `isEnrolledLearner(actor, courseId)` and `canReadCourseContent(actor, courseId)` in the shared
  ownership module (`apps/api/src/middlewares/guards/ownership.ts`), backed by the safe
  `isCourseGroupMember` enrolment query (`@cio/db/queries/group`) + `getCourseById` publish state.
  Rule: **staff (Admin/Tutor/Manager) bypass; a learner needs enrolment AND `is_published` + `status='ACTIVE'`.**
  Deny-by-default: anonymous/deactivated → false with no DB call. Tested in
  `apps/api/src/__tests__/authz/enrolment-content-access.test.ts`.
- Config-driven unit **type labels** (`UNIT_TYPES` in `@cio/utils/constants/unit-type`), the `ZUnitType`
  validator, and the nullable `lesson.unit_type` column (migration `0009`). No hardcoded type literals
  outside the config.

**Closed in Step 3 (authoring):**
- **G1 CLOSED** — every course/unit/phase authoring **write** now uses bare `requireAdmin`
  (`course.ts` create/update/delete/tags; `section.ts` all 5; `lesson.ts` create/update/delete/reorder;
  `content.ts` update/delete; `lesson-language.ts` upsert/update). Learner GET/read + learner writes
  (comments, completion, watch-progress) stay enrolment-gated. The two automation-key routes
  (`content /reorder`, course `/landing-page`) keep their `…OrAutomationKey(['course:write'])` guard —
  machine-integration paths, learner-excluded, not used by the authoring UI (documented residual).
- Config-driven `unit_type` label is wired end-to-end: `ZUnitType`/`ZUnitTypeNullable` on
  `ZLessonCreate`/`ZLessonUpdate`, a Type select on the lesson Settings tab, persisted via `updateLesson`.
- Canonical **0-based** ordering routed through the shared `reindexOrder` helper
  (`@cio/utils/functions/reorder`) in the dashboard reorder handlers — a clean `0..n-1` permutation
  (no gaps/duplicates) after arbitrary within-/cross-phase moves. Tested in
  `apps/api/src/__tests__/reorder-reindex.test.ts` + behavioral/static wiring in
  `authz/authoring-admin-only.test.ts`.

**Closed in Step 4 (materials serving):**
- **G2 CLOSED** — `requireCourseContentRead` applies `canReadCourseContent` on the lesson GET +
  lesson-language GETs, so an enrolled learner of a **draft** course is denied (staff bypass). Closes the
  fail-open in `assertEnrolledStudentContentAccess`.
- **G3 CLOSED** — the standalone `POST /course/presign/{document,video}/download` now requires a `courseId`
  and runs `assertCourseMaterialDownloadAccess`: no courseId ⇒ staff-only (org-asset path); with courseId ⇒
  content-read rule + (non-staff) every `materials/…` key must be a **current** material of the course. This
  is the authoritative revocation point — a removed material's key is denied. Non-material document uploads
  (exercise submissions) stay on the shared endpoint unchanged (flat key, no courseId) — their own coursework
  access model is Phase 3's concern; Step 4 still tightens them from `requireActor()` to the course-read gate
  when a courseId is supplied.
- **Materials model**: files (`lesson.documents`, private `documents` bucket, `materials/{courseId}/…` keys),
  rich text (`lesson_language.content`), and labeled links (`lesson.links`, migration `0010`). Tested in
  `apps/api/src/__tests__/authz/materials-access.test.ts`. Live upload→retrieve roundtrip + raw-bucket-fails
  verified against the dev stack.

## 5. Decision log & Phase-1 delta

**Decisions (owner to confirm/adjust):**
- **Tutor-allocation predicate denies until Phase 3.** Phase 1 adds the predicate (the seam where a
  future allocation table is consulted) and hard-codes it to **deny** — a tutor reaches no
  individual learner's data until Phase 3 wires allocation.
- **PII `profile` table is Admin-only in Phase 1.** Tutors/Managers do not read learner name/email
  via profile in Phase 1 (owner may widen later — e.g. tutor sees allocated learners' names in Phase 3).
- **Manager role added to the schema in Phase 1** (role id 4). Its *features* (reports, allocation,
  approvals) arrive in Phases 3/5/7; Phase 1 only establishes the role + "never config/user-mgmt".
- **Deny-by-default in all authenticated areas**, on both API and dashboard.
- **Role + status resolved through one server-side helper** (Step 2); no route derives role/session ad hoc.

**Phase rows:** entries marked Phase 2–7 above are inventoried now but their *feature* work lands in
that later phase; Phase 1 only ensures each is guarded (role+ownership) and deny-by-default.

**What Steps 2–8 must build (delta):**
1. **Schema (Step 2):** add Manager role (id 4); add a per-user/membership **status** (active/
   deactivated) + block live sessions; add the **allocation predicate** seam (deny until Phase 3);
   **audit_event** table.
2. **Single resolver (Step 2):** one server-side helper returning `{role, status}` for a caller in a
   scope; collapse the 4 org-admin variants + ~9 duplicated course/cohort checks.
3. **API guards (Step 3/5):** close every §4 gap — bind object ids to the caller's scope (submission→
   its course; child objects→path parent; quiz/dash/community→resolved org, not header-vs-query);
   fix mis-gated roster/import/grade endpoints; scope presign to owned keys; admin-gate billing.
4. **Dashboard guards (Step 3):** server-side role+ownership guard on every authenticated route;
   deny-by-default; fix unanchored public regexes + slug-trust; deny (not silent-empty) on 403.
5. **Admin user management (Step 6):** create + invite, role change effective next request (bust the
   1h cookie cache), deactivate blocks login + live sessions.
6. **Audit (Step 5-ish):** user created / role changed / status changed / profile edited — no PII
   values in metadata.
7. **Tests (Step 4/8):** per-role allow/deny; learner blocked from staff routes; learner A blocked
   from learner B; anonymous redirected; deactivated-with-live-session blocked; PII admin-only.

---

## 6. Verification (spot-checks performed)

Six inventory rows re-opened against the code (incl. ≥2 gap rows):
1. `submission.ts:31` → `courseTeamMemberMiddleware`; `services/submission/submission.ts:815` loads
   `getSubmissionById(submissionId)` with no courseId compare ✓ (gap A).
2. `cohort.ts:103,117` → `authMiddleware` only, org from `?organizationId`/body ✓ (gap D).
3. `mark.ts:9` → `courseMemberMiddleware` (STUDENT allowed) ✓ (gradebook gap).
4. `presign.ts:181` → `POST /document/download` guarded by `authMiddleware` only ✓ (gap H).
5. `org-admin.ts:14`/`org-team-member.ts:14`/`org-member.ts:12` → role vs `cio-org-id` header ✓.
6. Dashboard `hooks.server.ts` session-only gate + no server load on `org/[slug]/settings/*` ✓.

Completeness: every dashboard route group and every API router under `apps/api/src/routes` is
represented above exactly once.

---

## 7. Phase 3 — coursework loop (LIVE as of Steps 2–5, 2026-08-17)

The Phase-3 rows are no longer "planned/deny" — they are implemented, guarded and tested. The tutor↔learner
allocation table is real; the Phase-1 `isAllocatedTutor` deny-stub is now the DB-backed predicate.

| Surface | Endpoint | Live guard | Target access |
|---|---|---|---|
| Allocation manage | `GET/POST/DELETE /organization/allocations` | `requireManagerOrAdmin` | **Manager or Admin** |
| Coursework submit | `POST /course/:courseId/lesson/:lessonId/coursework` `/coursework/presign` | `requireCourseworkSubmit` | **Enrolled learner, self, published course** — and **closed once the unit is passed** |
| Coursework read (own) | `GET …/coursework` (metadata + result + feedback) | `requireActor` + self-scoped by `actor.userId` | **self only** (learner sees only their own) |
| Coursework detail | `GET …/coursework/:submissionId` | `requireActor` + `canReadCoursework` | **self / allocated tutor / Admin**; Manager **NO** |
| Coursework file download | `POST …/coursework/download` | `assertCourseworkDownloadAccess` (key bound to a readable submission) | same set; a guessed key → 403 |
| Caseload | `GET /caseload`, `GET /caseload/learners/:learnerId` | `requireStaff` + allocation re-check on detail | **Tutor** (allocated only) **or Admin**; Manager/Learner **NO** |
| **Result write** | `POST /caseload/submissions/:submissionId/result` | `requireStaff` + `recordResult` (allocated-tutor/Admin, latest-only, no re-mark) | **allocated tutor OR Admin**; Manager/Learner **NO** |

Notes:
- **Result values + "passing" values come from config** (`@cio/utils/constants` — `RESULT_VALUES`,
  `PASSING_RESULTS`). No `PASS`/`REFER` literals in queries or components.
- `hasLearnerPassedUnit` = the **latest marked version**'s result is passing (a later Refer overrides an
  earlier Pass). Phase 4 consumes it; **no gating/locking of any other session exists** — the only unit-level
  effect is that a **passed** unit closes its OWN upload.
- **Audit**: `allocation.created/removed`, `coursework.submitted`, `result.entered` — ids + values only,
  **never** learner names/emails or **feedback text**.
- The legacy stock `submission`/`exercise`/`mark` marking stack (gaps A / gradebook / course-team authz) is
  **untouched and unused** by the coursework loop — the new flow keys on **allocation**, never course-team
  membership, so those gaps cannot leak in.

---

## 8. Phase 4 — sequential unlock (LIVE as of Step 2, 2026-08-17)

Per-course setting `course.sequential_unlock` (Admin authoring only, default **off**). When ON, a non-staff
**learner** is additionally gated per unit by the canonical `isUnitUnlocked(courseId, lessonId, learnerId)`
(docs/UNLOCK-MODEL.md): a session is locked until the **nearest preceding non-exempt** unit has a passing
result (Phase-3 `hasLearnerPassedUnit`); `induction`/`id-check` units (config `GATING_EXEMPT_UNIT_TYPES`) are
exempt + transparent. Computed **live**, no stored lock bit. **Staff are never gated; toggle-off courses are
fully open.** The added condition on each affected learner row:

| Surface | Endpoint | Base guard | Phase-4 added gate |
|---|---|---|---|
| Unit content read | `GET /course/:courseId/lesson/:lessonId` | `requireCourseContentRead` | learner + locked unit → **403** (`isUnitUnlocked` inside the guard) |
| Unit rich text | `GET …/lesson/:lessonId/language[/:locale]` | `requireCourseContentRead` | same **403** |
| Coursework submit | `POST …/lesson/:lessonId/coursework[/presign]` | `requireCourseworkSubmit` | learner + locked unit → **403** (beside `isUnitUploadClosed`) |
| Material download | `POST /course/presign/{document,video}/download` | `assertCourseMaterialDownloadAccess` | non-staff: each material key → owning `lessonId` (new `getMaterialKeyLessonMap`) → locked → **403**. Closes gap **H** for the gating check |

Notes:
- **Refusal style unchanged** — `403` via `forbidden(c, 'This session is locked — complete the previous
  session first')` (middleware) / `AppError(FORBIDDEN, 403)` (assert path). No deviation from the doc.
- **PDF exports** (`POST …/lesson/download/pdf`, `POST …/download/content`) render **client-supplied** body
  content (no server fetch by id) → not a locked-unit content leak; the content-read 403 above is the gate.
- **Outline** (`GET /course/:courseId/lesson`, `GET /course/:courseId`) is **annotated** (not refused) so the
  learner sees all sessions with locked markers — the learner UI + annotation land in Step 3.
- **One enforcement path:** every point calls the single `isUnitUnlocked`; there is no second lock
  implementation and no denormalised lock column (only the `sequential_unlock` toggle is stored).

### 8a. Learner-facing lock states + course-view surface (Step 3, 2026-08-18)

- **Outline unlock map** — `GET /course/:courseId/unlock` (`courseMemberMiddleware`) returns per-unit
  `{ unlocked, lockedByTitle }` for the requesting actor (staff / toggle-off → all open). Presentation only;
  the outline + lesson page read it to show locked state + the "complete <session> first" hint. Same
  `isUnitUnlocked` rule (shared `findGatePredecessorIndex`), no client chain logic.
- **Course-view surface opened to enrolled learners.** `(app)/courses/[id]/+layout.server.ts` relaxed from
  `requireAdmin` → `requireActor` so an ENROLLED learner reaches the **lesson view** in read-only mode
  (content-read / material / coursework / unlock all API-enforced; edit affordances are role-gated client-side
  and every authoring/marking mutation is `requireAdmin` on the API). To keep authoring/marking pages
  admin-only after the relax, **each admin sub-page now carries its own `requireAdmin`** server guard:
  `settings, people (layout), marks, submissions, analytics, compliance, attendance, certificates,
  certificates/editor, landingpage, ai-tutor, exercises/[exerciseId]`. `lessons` + `lessons/[lessonId]` are
  the only learner-open routes; the layout's `isPermitted` dialog still blocks non-members. Net: admin pages
  are exactly as protected as before; the only new access is enrolled-learner → their own lesson view.

---

## 9. Phase 5 — progress, completion, reports & lite onboarding (LIVE, 2026-08-18)

Progress and completion are **result-derived** (docs/PROGRESS-MODEL.md) — a durable `course_completion` row is
written transactionally when every non-exempt unit is passed. One shared computation (`computeProgress`) backs
the learner view, the reports, and the LMS-home overlay.

| Surface | Endpoint | Live guard | Target access |
|---|---|---|---|
| Learner progress (self) | `GET /course/:courseId/learner-progress` | `courseMemberMiddleware` + computed for `actor.userId` only | **Enrolled learner, self only** — no learnerId parameter exists, so one learner can never read another's progress |
| LMS-home progress overlay | `GET /organization/courses/enrolled` | `authMiddleware` + self (`user.id`) | **self only** — the learner's own enrolled courses, progress counters overridden with their result-derived passed/total |
| Provider-wide report | `GET /reports/progress?courseId=…`, `GET /reports/progress/courses` | `requireManagerOrAdmin` + course bound to `actor.orgId` | **Manager or Admin**; Tutor + Learner **403**, anon **401**. **No profile PII** — name from the `user` table, never `profile` |
| Lite onboarding | `POST /organization/users/onboard`, `GET /organization/users/onboard/courses` | `requireAdmin` | **Admin only**; Manager/Tutor/Learner **403**, anon **401** |

Notes:
- **Completion write** has no endpoint — it fires inside the `recordResult` transaction (`ON CONFLICT DO
  NOTHING` on `UNIQUE(learner_id, course_id)`), audited `completion.recorded` (ids only), and is backfilled
  once through the same rule code.
- **Reports carry no profile PII** — proven at the serialisation level (row keys are exactly
  `{learnerId, name, passed, total, completed, completedAt, currentPosition}`) and by a live fixture whose
  populated profile values never appear on the wire.
- **Lite onboarding adds no new audit action** — it composes Phase 1 `createOrgUser` (→ `user.created`) plus
  the existing course enrolment. The credential is the learner's own login from the set-password invite.
- **One notion of progress for learners** — the stock self-asserted completion is hidden in the course view
  (Step 3) and the LMS-home surfaces read the result-derived overlay, so no second "complete" state shows.

## 10. Phase 6 — comms centre (LIVE, 2026-08-18)

Notifications, messaging, announcements and per-user email preferences (docs/COMMS-MODEL.md, decisions D1–D4).
One pipeline (`emitNotification`): an in-app row per recipient ALWAYS; a content-light email only when the
recipient's per-category preference is on (config default when unset). Messaging threads are bound to the
(tutor, learner) allocation **pair**, not to an allocation id, and go read-only (`archived_at`) on reallocation.
COMMS-MODEL.md §7 is the canonical comms access table; the enforced guards are:

| Surface | Endpoint | Live guard | Target access |
|---|---|---|---|
| Notification centre (self) | `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all` | `requireActor` + `user_id = actor.userId` | **Self only** — no userId parameter exists; a foreign notification id marks nothing |
| Email preferences (self) | `GET /notifications/preferences`, `PUT /notifications/preferences/:category` | `requireActor`; actor from session, only the category is a path value | **Self only**; anon **401**, unknown category **400**. Effective value from the single `getCategoryEmailEnabled` resolver |
| Messaging | `POST /messages/open`, `GET /messages/threads/:id`, `POST /messages/threads/:id/messages`, `/read`, `GET /messages/my-tutor` | `requireActor` + participant/allocation/not-archived in-service (`isAllocatedTutor` / participant) | **Allocated tutor↔learner participants only**; **Admin read-any / write-none** (D2); **Manager excluded** (D2); non-allocated tutor + other learners **403**. TEXT ONLY — no attachment field or column exists |
| Announcements — read | `GET /announcements`, `GET /announcements/course/:courseId` | `requireActor` + scope filter (provider-wide to all; course-scoped to enrolled; staff see all) | Enrolment-scoped + provider-wide; unenrolled learner sees neither the course-scoped announcement nor its notification |
| Announcements — compose | `POST /announcements` | `requireManagerOrAdmin` + `isRole(ADMIN, MANAGER)` in-service | **Admin + Manager only** (D1); **Tutor + Learner 403**; anon **401**. Audited `announcement.published` (ids only) |

Notes:
- **No user-id-bearing surface** for notifications or preferences — the actor is always the session actor, so
  "read/write another user's notifications/preferences by id" is a non-existent route, not merely a refused one.
  The one id-accepting call (mark-one-read) is self-scoped: supplying another learner's notification id marks
  nothing for them (verified adversarially, docs/PHASE6.md §4 row D2).
- **Tutor learner picker (2026-11-23):** `GET /messages/my-learners` — tutor-only, own allocated ACTIVE learners
  (`[]` for other roles); returns learner email. Contact email is exposed to an allocated pair only
  (`my-learners`, `my-tutors`, `my-tutor`, thread `counterpart.email` null for Admin/previous tutor,
  `/lms/dashboard` `tutors[]`).
- **Notification names (2026-11-23):** a tutor sees a learner's name/link in submission and message notifications
  only while that learner is CURRENTLY allocated to them; otherwise the generic text.
- **No-attachments invariant** — the `message` table has no attachment column and the send schema is a bounded
  string; attachment-shaped payloads are stripped and a non-string body is rejected 400 (PHASE6.md §4 B1/B2).
- **Emails are content-light everywhere** — announce + link only; no message body, feedback, result value, file,
  or PII beyond a display name (PHASE6.md §3).

## 11. Phase 7 — governed intake (Step 2 LIVE, 2026-08-18)

Signup stays invite-only and the public registration form is the sole public entrance (docs/ONBOARDING-MODEL.md).
Account creation flows ONLY through staff provisioning (`createOrgUser` → set-password invite). The public form
writes a PENDING `registration` row and never touches the auth stack. Live-verified closure (Step 1 + this step):
`sign-up/email` → 400 (org-context, then `disableSignUp`); anonymous → 404; social → `SOCIAL_AUTH_NOT_ENABLED`;
`/signup` → 308 → `/register`. The two residual net-new-account plugins (`sso()`, `tokenExchange()`) are now
dropped from the plugin list when `PUBLIC_IS_SELFHOSTED === 'true'` (defense-in-depth, D5).

| Surface | Endpoint | Live guard | Access |
|---|---|---|---|
| Public register (create pending) | `POST /register` (via dashboard `(auth)/register` action) | `apiKeyMiddleware` + honeypot + per-IP rate limit (in service) | **Anonymous**, rate-limited; writes ONLY a `registration` row — no user/member/session. Duplicate existing-member OR open-pending email → neutral 409 (no enumeration); honeypot-filled → silent drop |
| Register course picker | `GET /register/courses` | `apiKeyMiddleware` | Published courses (id + title) for the form; sole-org resolved |
| Approval queue (list) | `GET /organization/registrations?status=` | `requireManagerOrAdmin` + org-bound | **Manager/Admin**; oldest-first; Tutor/Learner 403, anon 401 (Step 3) |
| Approve course picker | `GET /organization/registrations/courses` | `requireManagerOrAdmin` | **Manager/Admin**; published courses for the approve selector |
| Registration detail | `GET /organization/registrations/:id` | `requireManagerOrAdmin` + org-bound | **Manager/Admin** |
| Approve | `POST /organization/registrations/:id/approve` | `requireManagerOrAdmin` | **Manager/Admin**; composes Phase-5 `onboardLearner` (user+enrol+invite); one-way + race-safe (atomic `WHERE status='pending'` claim); audited `registration.approved` |
| Reject | `POST /organization/registrations/:id/reject` | `requireManagerOrAdmin` | **Manager/Admin**; note required; nothing created; audited `registration.rejected` (note on the row, never in metadata) |

`registration.submitted` notifies every Manager + Admin through the Phase-6 framework (new `registration`
category, email default ON). Approve/reject are **one-way** (a decided row is refused, 409) and race-safe (a
double-fire approval yields exactly one account). The dashboard queue is a top-level `(app)/registrations` route
(`requireManagerOrAdmin`), reachable from the Manager landing (`/reports`) and the staff email link.

### ID verification (Step 4 LIVE, 2026-08-19)

Staff record that a learner's identity was checked — status/method/who/when + an optional note. **No identity
document is stored, uploaded or attached anywhere** (D2, diff-swept). Informational only — it gates nothing
(Phase-4 unlock untouched).

| Surface | Endpoint | Live guard | Access |
|---|---|---|---|
| Record / read a learner's ID check | `PUT` / `GET /organization/id-verification/learner/:learnerId` | `requireActor` + in-service `isRole(ADMIN\|MANAGER) OR isAllocatedTutor` | **Manager/Admin OR the learner's allocated Tutor** (D3); a non-allocated tutor + any learner → 403 |
| Own status (self) | `GET /organization/id-verification/me` | `requireActor` + self (actor.userId) | **Self only** — no learner id in the call, so no one sees another's status; shown on id-check-typed units as plain info |

Audited `id_verification.recorded` with `{learnerId, status, method}` — **never the note text** and never any
document. Recording surface (UI moved 2026-11-23): admin Learners → **Edit details** dialog (removed from the tutor learner page; API unchanged — Admin/Manager/allocated tutor still allowed); the learner-facing status
line renders on id-check units in the lesson view.

## 8. Tutor = allocated learners only, on every surface (2026-10-28)

**Owner rule:** a Tutor sees ONLY learners allocated to them (`tutor_allocation`) — on every screen, API,
email and download. Being on a course's team (groupmember TUTOR row, the course→tutor assignment) grants that
course's **materials/units only**, never learner data. Learners see staff + themselves (no classmates). Admins
are unchanged. Newsfeed / lesson comments stay course-wide social (owner decision).

Central predicate: `visibleLearnerIdsForCourse(actor, courseId)` (`guards/ownership.ts`) — Admin = all enrolled,
Tutor = allocated ∩ enrolled (may be empty), anyone else 403. Learner-level checks keep using `isAllocatedTutor`.

| Surface | Before | Now |
|---|---|---|
| Tutor course page / submissions grid / download-all ZIP (`/caseload/courses/:id/**`) | course-team tutor saw every enrolled learner | allocated ∩ enrolled; course-team tutor with no allocations → materials + empty roster |
| `GET /course/:id` (+ `/slug/:slug`) `group.members` + `attendance` | full roster to any member / anonymous | Admin all; Tutor staff + allocated; Learner staff + self; anonymous none. `?slug` must resolve to the path course |
| Analytics, compliance overview + reset/extend/waive, invites, exercise/lesson notify-all | course team | `requireAdmin` + `requireCourseInOrg` |
| Compliance learner history | any course member | self / Admin / allocated Tutor |
| Legacy exercise submissions overview + video playback | course team saw all | Admin all; Tutor allocated; Learner own |
| Attendance POST | any staff, any student | Admin, or allocated Tutor; student + lesson must belong to the path course |
| Agent usage + tutor-usage leaderboards/summary | any org member (incl. learners) | org Admin |
| Cohort members / goals | cohort team | members list filtered per viewer; goals + member edits Admin-only |
| Quiz-submission + learner-joined emails | every course-team tutor | course Admins + the learner's allocated tutors (`createLearner` / Manage courses enrol and allocate in ONE transaction, and mail only after the commit, so the tutor is notified — per course since §8.1) |
| Admin overview | — | "Unallocated learners" warning (active, org-role learner, enrolled, no allocation; capped list of 25) |

**Switch tutor / Move learners (Admin only, 2026-11-17).** `POST /organization/allocations/switch` replaces ONE tutor
(A→B) for a learner and keeps any co-tutor; `POST /organization/allocations/move` moves all or chosen learners of A to
B. Each runs in one transaction (delete A's rows, insert B's with `ON CONFLICT DO NOTHING`, archive the A↔learner
threads), so there is never an "unallocated" window. A concurrent/repeated switch finds no row → 409. B must be an
ACTIVE tutor in the org; A may be inactive (a leaving tutor is the main case). After commit: A's unread
`message.received` / `submission.created` bell items about those learners are marked read; one `allocation.switched`
audit row per learner. Nobody is notified. The new tutor can READ the previous tutors' archived threads (never write);
see COMMS-MODEL.md D4. **Edit details:** `PUT /organization/users/:memberId/details` (Admin; tutor/learner targets
only) updates the name in BOTH `user.name` and `profile.fullname` in one transaction; email is never editable here.

Edge cases: reallocation → the old tutor loses all access immediately, including reading their old message thread
(results keep `recordedBy`); a tutor link is per learner and — since manage-courses (§8.1) — optionally **per course** (a learner on two
courses can have a different tutor on each; an unscoped link still covers all of the learner's courses);
co-tutors (2 allocations) both see the learner (on the courses each covers). **Open (single-org prod, logged for hardening):** several
pre-existing Admin routes (`/caseload/courses/*`, `/course/:id/members`, `/mark`, `/submission/*`) are not
bound to the course's org — only matters once a second organization exists.

### 8.1 Per-course tutor scope — "Manage courses" (2026-12-01)

**Owner rule (strict per-course):** when a learner has a different tutor on each course, tutor B sees/marks only
course 2 and tutor A only course 1. Nothing changes for any existing learner: every pre-existing link is
**unscoped** (= all of the learner's courses), so behaviour is identical until an admin assigns a different tutor to
one of a learner's courses.

**Model.** `tutor_allocation` stays ONE row per tutor↔learner pair (`tutor_allocation_pair_unique`; switch/move, the
create 409 and the email readers all rely on it). Migration `0044` (Gecko; Pearl's 0030) adds `tutor_allocation.scoped boolean NOT NULL
DEFAULT false` and `tutor_allocation_course(allocation_id → cascade, course_id → cascade, PK both)`:

| Link | Meaning |
|---|---|
| `scoped = false` (every existing row) | the tutor covers **all** of the learner's enrolled courses — **unscoped = all courses** |
| `scoped = true` + rows | only the listed courses |
| `scoped = true`, no rows | **no course access** — fails closed (the link still counts for messaging) |

**Canonical save.** A tutor who covers ALL of the learner's enrolled courses is stored unscoped; otherwise scoped with
the explicit list ("all" is judged against every course the learner is a member of — enrolled **and** withdrawn — so a
withdrawn course never leaks to a tutor who only held the others). A learner with one tutor who gets a second course with the same tutor causes **no link change**.
Tutor A (all courses) + tutor B assigned course 2 → in the same transaction A becomes scoped to the other courses, A
loses course 2 immediately and A's unread course-2 bell items are cleared.

**One primitive, every course-specific check passes the course** (`packages/db/src/queries/allocation/allocation.ts`,
`middlewares/guards/ownership.ts`):

- `isAllocatedTutor(actor, learnerId, courseId?)` / `isTutorAllocatedToLearner(tutor, learner, courseId?)`: **with** a
  course the link must also *cover* it; **without** one it means "ANY link" — used **only** for messaging and identity.
  Never use the course-less form for a course-specific decision.
- `getTutorCourseScope(tutor, learner)` → `'all' | Set<courseId> | null`; batched `getTutorScopesForLearners(tutor, ids?)`;
  `listTutorsForLearner(learner, courseId?)`; scope-aware `listAllocatedLearnerIdsForCourse` / `isTutorAllocatedToCourse`.
- Pure helpers in `services/caseload/tutor-scope.ts` (`scopeCoversCourse`, `scopeReachesAnyCourse`, `hasScopedLinks`);
  callers only filter when at least one of the tutor's links is actually scoped, so the unscoped path is untouched.

| Surface | Per-course rule |
|---|---|
| Coursework read, downloads (submission **and** tutor-feedback files; per-request memo keyed learner+course) | `canReadCoursework` checks the **submission's** course |
| Marking (`recordResult`), feedback upload (`presignFeedbackUploads`) | the submission's course |
| Caseload queue + learner detail | rows/units only for covered courses; **403 when no course is in scope** |
| Tutor pipeline / admin-overview per-tutor numbers, progression list + detail | covered (learner, course) pairs only; detail 403 when no course in scope |
| Attendance POST, compliance learner history, video-recording playback | the path course |
| Course roster (submissions grid, ZIP, member visibility) | via `visibleLearnerIdsForCourse` → scope-aware `listAllocatedLearnerIdsForCourse` |
| Notification **recipients** (submission, quiz, "learner joined") | `listTutorsForLearner(learner, course)` — only the tutor(s) covering that course |
| Notification centre | a `submission.created` row names the learner only if that course is in the tutor's scope; `message.received` uses ANY link |
| **Stay learner-level (any link)** | messaging (one conversation per tutor↔learner pair), ID verification, announcements, learner dashboard / tutor-feedback — these gain a `courses[]` label per tutor (display only, never an access decision) |

**Other rules.** Removing a course drops it from every tutor's scope; a **scoped tutor left with no course loses the
link** and their thread is archived (`archiveThreadForPair`, read-only history kept). Switch tutor A→B: B inherits A's
scope (merged if B already has a link); optional "only this course". Move learners transfers scope inside
`moveAllocationsTx`. A tutor removed from a course team while still assigned warns (lists the affected learners)
rather than blocking — access follows the link. A **deactivated tutor** cannot be picked (an existing one is flagged).
Enrolments added through a course's **People** page are covered only by unscoped tutors: if every tutor is scoped the
learner shows "No tutor for this course" and joins the admin overview **Unallocated** warning.

### 8.2 Withdrawn learner — role 5 `WITHDRAWN` (2026-12-01)

"Remove a course" must not delete the course membership row (that cascades away `course_completion_record` — completion
and certificate date — and fails for learners with attendance/comments/newsfeed rows). Instead the membership is
**withdrawn by role swap**: `groupmember.role_id` 3 → **5 WITHDRAWN** (seeded by `0044`). Re-adding flips it back to 3,
so all work, marks, progress and certificates return.

- `WITHDRAWN` (`ROLE.WITHDRAWN = 5`, `@cio/utils/constants`) is a **course-membership marker only** — never an
  organization-member role, never an actor role (`roleIdToName(5)` → `null`).
- Every `role_id = 3` query already excludes them. The membership predicates with **no** role filter were patched:
  `isUserCourseMember`, `isCourseGroupMember`, `isUserCourseMemberOrOrgAdmin`, `getGroupMemberIdByCourseAndProfile`.
- **No access:** `courseMemberMiddleware` → 403 *"Your enrolment in this course was withdrawn. Please contact your
  administrator."* (program-backfill is not consulted). Content read, submit and downloads follow the membership predicates.
- **Links cannot re-enrol:** an invite link (`acceptStudentInvite`) or the public join link (`enrollInCourse`) for a
  withdrawn learner → 403 with the same message, and the invite is **not consumed** (the transaction rolls back).
  Re-enrolment is an admin action (Manage courses) only.
- The course **People** list (and the v1 API behind it) excludes role 5.

### 8.2a Apprenticeship vs course scope (Gecko-only; owner decisions 6a-9a)

In Gecko the `tutor_allocation` row is ALSO the apprentice's **named tutor**, so the course scope and the apprenticeship
module share one table and these rules keep them from colliding:

- **Apprenticeship screens and `appr.*` alerts are for whole-learner (UNSCOPED, `scoped = false`) tutors and programme
  tutors only.** A tutor limited to ONE regular course by Manage courses does not see the portfolio, evidence, OTJ, reviews,
  onboarding or gateway of the same learner and gets no `appr.*` notification. Denied requests answer 404 exactly like a
  tutor with no link. Implemented once: `isAllocatedTutor(actor, learner, undefined, { unscopedOnly: true })`
  (`services/apprenticeship/access.ts`), `listTutorsForLearner[InOrg](..., { unscopedOnly: true })` (notifications,
  onboarding, maintenance scans) and `and ta.scoped = false` in every raw `tutor_allocation` read of
  `queries/apprenticeship/{tutors,summary,enrolment}.ts`. Messaging, ID verification, announcements and the learner's own
  tutor cards stay "any link".
- **The named tutor is protected.** Manage courses and "switch tutor for one course" never narrow, scope or delete the
  whole-learner link of a learner with an active apprenticeship (`listProtectedNamedTutorIds`): the named tutor keeps
  covering every course alongside the course's chosen tutor. Switching ONE course away from that tutor is refused
  (409 "…is the apprenticeship tutor for this learner…"); switching the whole learner is unchanged. `addNamedTutor` and
  apprenticeship enrolment force the link unscoped (`ensureNamedTutorLinkUnscoped`), and `getAllocationIdForPair` only
  sees unscoped links, so the apprenticeship screens can never delete a course tutor's link.
- **Removing a course from an apprentice has no rule yet** (apprenticeships do not enrol on courses; `appr_programme` /
  `appr_enrolment` carry no course id). A `SEAM(appr-course-link)` comment in `services/organization/learner-courses.ts`
  marks where to add one.
- **Two independent withdrawals:** apprenticeship withdrawal (`appr_enrolment.withdrawn_at`) and course withdrawal
  (`groupmember.role_id = 5`) never update each other. `countRegularCourses` ignores role 5.

### 8.3 Admin endpoints (Admin only; Manager / Tutor / Learner 403, anonymous 401, other org 404)

| Endpoint | What |
|---|---|
| `GET /organization/management/learners/:memberId/courses` | `{ version, learner, courses[{courseId,title,status: enrolled/withdrawn,tutors[],teamTutors[]}], assignable[{courseId,title,previouslyEnrolled,teamTutors[]}], namedTutorIds[] }` (Gecko: `namedTutorIds` = the apprenticeship tutors Manage courses never changes; `:memberId` = the learner's organizationmember id) |
| `PUT /organization/management/learners/:memberId/courses` | body `{ version, courses:[{courseId,tutorId}] }` (≤50, unique courseId): **declarative + idempotent**, one transaction under a row lock; courses absent from the list are withdrawn. Stale `version` → **409** "refresh" (an identical double-click is a no-op 200). Validates: course in this org and published (unless already enrolled), tutor an ACTIVE org tutor **on that course's team** (else 400) |
| `POST /organization/management/courses/:courseId/team` | `{ tutorId }` adds an existing active tutor to the course team (idempotent) — the "Add a tutor to this course" action |
| `POST /organization/management/learners` | create-learner now takes `enrolments:[{courseId,tutorId}]` (1–20); the legacy `courseId`+`tutorId` still works; both go through the same service |

After commit (best-effort — a failure here never fails the request): compliance records for new enrolments, clearing the
losing tutors' bell items, audit rows, and the new-course email to that course's recipients only. **Audit** (ids only,
never names/emails): `enrolment.added`, `enrolment.withdrawn`, `allocation.scope_changed`
(`{learnerId, tutorId, courseIds, linkRemoved}`; it records a change in a tutor's *effective* course coverage, so it also
fires when an unscoped tutor's coverage grows with a new course even though the stored link row is unchanged). Tests:
`authz/allocation-course-scope(.views).test.ts` (tutor × course × surface matrix + parity),
`authz/learner-courses-{authz,service}.test.ts`, `authz/withdrawn-learner.test.ts`, `hygiene/manage-courses-migration.test.ts`; Gecko-only: `authz/named-tutor-protection.test.ts`, `authz/apprenticeship-course-scope.test.ts`, `allocation-switch-named-tutor.test.ts`, `apprenticeship-course-scope-db.test.ts` (opt-in real DB).

### 8.4 Apprenticeship notification names (2026-12-07)

`appr.*` bell rows follow the submission/message privacy rule: a tutor is shown a learner's name only while that learner is
currently reachable by them (whole-learner allocation, or an assigned apprenticeship programme); a course-scoped link, a
de-allocated learner or a forged/old row falls back to the generic text. Admins see names; a learner only sees the staff
member who acted. Mailto/Email buttons expose a tutor's address to the apprentice for NAMED (allocated) tutors only, never programme tutors.
