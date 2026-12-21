# Gecko Apprenticeships

A second learning flow beside diploma courses: apprenticeship **programmes** (qualification → units → criteria) with
learner **evidence** mapped to criteria, tutor marking, unit dates, actual-vs-expected progress, off-the-job (OTJ)
hours and a RAG status. Functionally modelled on an existing e-portfolio product, deliberately simpler: one portfolio
page, things open in place, no page-hopping. Owner decisions: 2026-11-06.

Build order: **A — admin view (done)**, B — tutor view, C — learner view.

## Separation from the diploma flow

A programme is its own record (`appr_programme`), **not** a `course` row, so none of the diploma lists, counts,
reports, progress or certificates can see it. The diploma code is touched in exactly three places:

1. `apps/dashboard/src/lib/features/course/components/new-course-modal.svelte` — 5th card "Apprenticeship" creates a
   programme instead of a course (the 4 course types run the same code as before).
2. `apps/dashboard/src/lib/features/ui/navigation/org-navigation.ts` — the "Apprenticeships" sidebar item (admin only).
3. `apps/api/src/app.ts` — `.route('/apprenticeship', apprenticeshipRouter)`.

Plus one security line in `apps/api/src/middlewares/guards/ownership.ts`: `apprenticeship/` file keys are refused by
the course-materials download (they are served only by the apprenticeship evidence download).

Learners are ordinary org learners; tutor ↔ learner allocation (`tutor_allocation`) is reused unchanged.

## Rules (one module)

`packages/utils/src/functions/apprenticeship-progress.ts` + constants `packages/utils/src/constants/apprenticeship.ts`.
Used by the API, the cache recompute and the CSV export, so every screen shows the same numbers.

- Only **Accepted** evidence counts. A criterion is met when accepted mappings ≥ its required count; partial credit
  for required > 1. One piece of evidence can map to criteria in several units.
- Unit actual % = criteria met (weighted by required count), floored. Qualification actual % = average of its units.
- **Expected %** = position of today in the window (unit: start → target date; programme: start → planned end).
- **Status**: Complete (100%) · Dates not set · On target (actual ≥ expected) · Behind (gap ≤ concern gap, default 15)
  · Concern (gap > 15).
- **OTJ target** = weeks × min(contracted hours, cap 30) × 20%, or a per-learner override. OTJ done = accepted evidence
  marked "include in off-the-job".
- Org-tunable (Apprenticeships › Settings): concern gap, OTJ %, weekly cap, evidence types (23 defaults).

Expected % and status depend on the date, so they are **computed on read**, never stored. Only action-driven values
are cached (`appr_enrolment.actual_pct / otj_minutes / *_count`, `appr_enrolment_unit.actual_pct`), recomputed in the
same transaction as every change (`apps/api/src/services/apprenticeship/progress.ts → recomputeEnrolment`).

## Evidence lifecycle

Submitted → **Accepted** or **Referred** (staff review confirms/edits the criteria mapping). Referred → Submitted when
the learner edits it (Phase C). Reopening Accepted is admin-only. Concurrent reviews get a 409. Every change writes an
AUDIT note (who, what, status at the time); GENERAL notes are comments. Files: private `documents` bucket under
`apprenticeship/{programmeId}/{learnerId}/{evidenceId}/…`, presigned upload/download, keys checked on save.

## Access (one helper)

`apps/api/src/services/apprenticeship/access.ts`: ADMIN = whole org · TUTOR = learners allocated to them (NAMED tutor)
OR every enrolment of a programme they are assigned to (PROGRAMME tutor, per enrolment — never the same learner on
another programme) · LEARNER = self. Anything not visible is a 404. Phase A routes are admin-only; B/C only open routes.

## Data

Tables (migration `0027_apprenticeships.sql`): `appr_programme`, `appr_qualification`, `appr_unit`, `appr_criterion`,
`appr_enrolment`, `appr_enrolment_unit`, `appr_evidence`, `appr_evidence_criterion`, `appr_evidence_note`,
`appr_evidence_type`, `appr_settings`. Statuses are varchar validated against the constants (no Postgres enums).

**One programme = one course** (owner, 2026-11-09). Each course (e.g. NCFE L3 Adult Care, NCFE L5 Adult Care) is its
own programme with exactly one qualification; the UI no longer adds a second one. Editing the programme's title /
reference / level / awarding body mirrors them onto that single qualification. The schema still allows several (older
programmes that have more keep a per-qualification header with edit / move / delete). `appr_programme.awarding_body`
(migration `0028`) drives the Programmes list column + filter.

## Import

Programme › Import accepts our CSV (`unit_code, unit_title, criterion_code, criterion_text, group, required,
unit_ref, criterion_ref`) **or a Skills Portfolio "Export All Unit Data" file as-is** (`code, unitTitle, name,
description, completedItems, requiredItems`; `completedItems` is learner progress and is ignored). Preview first;
apply saves valid rows and lists bad ones. Re-imports update by reference, never duplicate. A single-unit export has
no unit title, so import "All Units" first.

## Admin screens (Phase A)

Apprenticeships › **Learners** (table with qualification + OTJ bars, status, tutor, to-mark; filters; Add learner) ·
learner **portfolio** (summary strip; tabs Units with inline criteria, Criteria map, Evidence, Off-the-job, Achieved;
Edit dates & hours; Spread unit dates; Export CSV; evidence side panel for add/edit/review/notes/files) · **To mark**
queue · **Programmes** (list with status / level / awarding body filters + search; setup page = details, then units
collapsed with their criteria inside, + import) · **Settings**.

## Tutor screens (Phase B)

The /org area is admin-only server-side, so tutors get the same screens inside their caseload shell:
**/caseload/apprenticeships** (learners — only those allocated to them), **…/learners/[enrolmentId]** (portfolio) and
**…/to-mark**, plus "Apprenticeships" + "To mark" in the tutor sidebar. Links follow the shell
(`features/apprenticeship/utils/paths.ts`). API: learners table, portfolio, unit dates / spread, CSV export, every
evidence route, and READ of the programme list + settings bundle are `requireStaff`; the services 404 any learner not
allocated to the tutor. Admin-only: enrolling a learner, programme dates / hours / OTJ override (route + service),
programme setup, settings writes, reopening accepted evidence. Hidden for tutors in the UI: Add learner, the tutor
filter, Edit dates & hours.

## Learner screens (Phase C)

In the learner shell: **/lms/apprenticeship** (one apprenticeship opens straight into its portfolio; several show a
pick list) and **/lms/apprenticeship/[enrolmentId]**. "My apprenticeship" shows in the learner menu only when the
learner has an enrolment (`features/apprenticeship/api/my-apprenticeship.svelte.ts`, loaded by the /lms layout). API
routes open to LEARNER (`requireRole('ADMIN','TUTOR','LEARNER')`): own learners list, portfolio, CSV export, evidence
list / create / presign / download / detail / edit / notes, criterion evidence, settings read. Staff-only still: unit
dates + spread, To mark, review. The services force a learner's evidence to SUBMITTED, allow edits only while
SUBMITTED / REFERRED (editing REFERRED resubmits it) and make their notes GENERAL. Hidden for learners in the UI: the
status picker, unit-date edit, Spread unit dates (and Edit dates & hours).

## Verified

API tests 793 pass / 15 known baseline failures. Local end-to-end (local Postgres + MinIO, 2026-11-06): create from
the course pop-up → import the 18-unit / 388-criterion export → add learner → spread dates → evidence across 2 units
with a file → To mark → accept with edited mapping → refer with a note → header, units, criteria map, pop-up, OTJ,
CSV and learners list all agree; diploma "Self Paced" creation unchanged.

## Notifications (in-app)

The existing bell (all three shells) carries three types, in-app only (no email template; email is off on Gecko):
`appr.evidence.submitted` → the learner's allocated tutors when the apprentice adds evidence or resubmits referred
evidence; `appr.evidence.accepted` / `appr.evidence.referred` → the apprentice when it is marked (and when staff add
evidence straight as Accepted). Marking clears every tutor's "to mark" alert for that evidence
(`markNotificationsReadForEntity`). Links are built at read time (`services/comms/notification-centre.ts`): staff →
`/caseload/apprenticeships/learners/{enrolmentId}?evidence={id}`, apprentice → `/lms/apprenticeship/{enrolmentId}?evidence={id}`;
the portfolio opens that evidence's sheet. Sending lives in `services/apprenticeship/notifications.ts`, called after the
transaction and never fatal.

## Round 2 — Deploy 1 (2026-11-09): task plans, tasks, progress reviews, upload clean-up

Migration `0029_appr_tasks_reviews.sql` (additive): `appr_upload`, `appr_task_plan`, `appr_task_plan_item`,
`appr_task_plan_item_criterion`, `appr_task`, `appr_task_criterion`, `appr_review`; columns `appr_evidence.task_id`,
`appr_programme.review_interval_weeks` (default 12). Rules: `addMonths`, `taskDueDate`, `taskStatusFromEvidence`,
`isTaskOverdue`, `isWithinWindow`, `nextReviewDate`, `firstReviewDate`, `isReviewOverdue`, `reviewFullySigned`.

- **Task plans** (admin, Apprenticeships › Task plans): template per programme (title, valid from/to, brief files)
  with tasks (title, details, evidence type, sequence, **month offset**, expected time, brief files, criteria).
  **Assign** to learners → one task each, due = learner start + month offset (no start date → no due date); idempotent;
  outside the valid window or archived → refused. **Unassign** removes only still-Planned tasks. **Update assigned
  learners** pushes edits to Planned tasks (keeps a task's own files). Tutors may create **individual tasks** for their
  allocated learners. Routes: `/apprenticeship/task-plans/*` (admin), `/apprenticeship/tasks/*`.
- **Tasks**: portfolio **Tasks** tab in all shells; the learner "Answers" a task = evidence with `task_id`, criteria
  pre-ticked. Task status (Planned → Submitted / Referred → Complete) is re-synced in the evidence transaction under a
  row lock; overdue is computed on read. Learners lists + portfolio summary show overdue task counts.
- **Progress reviews** (portfolio **Reviews** tab): first review auto-scheduled at start + interval (past → today + 7,
  same rule everywhere: create, daily back-fill, start-date change). Scheduled → In progress → Awaiting signatures
  (needs held date) → signed by tutor, learner (own view) and employer (recorded by staff on their behalf until employer
  access exists, see `docs/APPRENTICESHIP-EMPLOYER.md`) → **Complete** (locked, snapshot stored, next review scheduled;
  never two open reviews). Fields lock after the first signature; concurrent edits → 409.
- **Notifications** (bell): `appr.task.assigned`, `appr.task.overdue`, `appr.review.sign`, `appr.review.due`; links open
  the portfolio on `?tab=tasks|reviews`.
- **Daily maintenance jobs** (`packages/core/src/services/apprenticeship/maintenance.ts`, scheduled in
  `apps/jobs/src/workers/maintenance.ts`): `apprUploadCleanup` (deletes uploads never saved, or dropped, after 24 h;
  never a key still referenced; re-checked per key), `apprTaskOverdueScan` and `apprReviewDueScan` (claim-before-notify,
  once only; review scan also back-fills missing first reviews). Evidence saved with an expired upload → 400.
- Verified: API 981 pass / 15 known baseline failures; independent security + correctness review (no HIGH; 1 MEDIUM +
  5 LOW fixed); scripted local E2E 58 pass / 0 fail (plan → assign → answer → refer → resubmit → accept → complete;
  access blocks; sync/unassign; review with three signatures → next review; notifications; upload clean-up; scans once).

## Round 2 — Deploy 2 (2026-11-09): GLH and gateway / EPA

Migration `0030_appr_glh_gateway.sql` (additive): `appr_glh_log`; `appr_enrolment.gateway_items`, `gateway_ready_notified_at`,
`gateway_passed_at/by`, `epa_booked_date`, `epa_result`, `epa_result_date`, `glh_minutes` (cache);
`appr_programme.gateway_checklist` (null = default). Rules: `glhTargetMinutes`, `glhDoneMinutes`, `glhExpectedMinutes`,
`gatewayState`, `apprStage`.

- **GLH**: GLH (hours) per unit in programme setup and the CSV `glh` column. Target = Σ unit GLH; done = GLH of complete
  units + staff logs (portfolio **Hours** tab; learner read-only); expected = target × programme expected %. Shown in the
  portfolio, learners lists and CSV; blank when no unit has GLH.
- **Gateway checklist** per programme (setup page; default: all units complete [auto], OTJ target met [auto], English,
  Maths, employer sign-off, tutor sign-off [manual]). Portfolio **Gateway** tab: auto items live from progress, manual
  items ticked by staff with notes; **Ready for gateway** → staff **Confirm gateway** (locks ticks); admin **Reopen**
  (only before an EPA result). EPA: booked date (≥ gateway date), result Pass/Merit/Distinction/Fail + date (≥ gateway
  date, not future); an achieving result sets `achieved_at`, Fail clears it; once a result exists only admins change it;
  concurrent EPA edits → 409. Stage chip (In learning / Ready for gateway / At gateway / EPA booked / Achieved / EPA not
  passed) in lists and the portfolio.
- **Learner lock**: after gateway is confirmed the apprentice can no longer add/edit evidence or notes (checked again
  inside the transaction); staff can. Overdue-task alerts stop for gateway/achieved learners.
- **`appr.gateway.ready`** → allocated tutors (same org) + org admins, once; cleared if readiness drops; released for
  retry if sending fails; the daily scan pages through every learner so none is missed.
- Verified: API 1064 pass / 15 known baseline failures; independent review (no HIGH; 2 MEDIUM + 4 LOW fixed); local
  E2E 51 pass / 0 fail (GLH, checklist, ticks, ready alert once, confirm, learner lock, EPA rules, reopen, scan) and the
  Deploy 1 script re-run 58 pass.

## Programme tutors + named tutors (2026-11-10)

Owner decision: tutors are assigned to apprenticeship programmes the way they are assigned to courses, AND each
apprentice keeps a named tutor.

- **Programme tutor** — `appr_programme_tutor` (migration `0031_appr_programme_tutor.sql`). Set per tutor in Tutor
  Management › **Apprenticeships** (exact-set save, admin only; archived programmes listed only while assigned). Sees and
  marks every apprentice on the programme (portfolio, lists, To mark, tasks, reviews, plan briefs) but gets no alerts.
- **Named tutor** — the existing `tutor_allocation` pair, picked at Add learner and now changeable on the portfolio
  (**Tutors** button, admin): add / remove, programme tutors shown read-only. Gets every tutor alert (evidence, overdue
  tasks, review due/sign, gateway ready). The pair is provider-wide, so removing one also ends that tutor's diploma
  allocation to the learner and archives their message thread (existing de-allocation behaviour). With no named tutor,
  tutor alerts reach nobody — the dialog warns.
- Any tutor who reaches the enrolment may sign a review as the tutor (cover).
- Learners list Tutor column / filter = named tutors.
- API: `GET|PUT /apprenticeship/tutors/:tutorId/programmes` (admin), `GET /apprenticeship/enrolments/:id/tutors`
  (anyone who can see the portfolio), `POST /…/tutors`, `DELETE /…/tutors/:tutorId` (admin). One SQL helper
  `tutorReachSql` scopes every tutor list. Tests `apprenticeship-tutors.test.ts`; local E2E 22 pass.

## Known gaps / next

- Employer access: design only (`docs/APPRENTICESHIP-EMPLOYER.md`). Email notifications when email is on.

Closed 2026-11-09: To mark shows the evidence Type and can add files; tutors marking from To mark get the criteria
tree (programme structure GET is `requireStaff`); Add learner pickers show full names
(`GET /apprenticeship/enrolments/options`, admin only); Skills Portfolio imports split the unit code off the title
(`splitUnitCode`; re-import fills an empty code only); file links open before the await (popup blockers).
Verified end to end on the local stack (learner upload → tutor alert → refer → resubmit → accept → learner alert,
every shell page and cross-role block) — API 855 pass / 15 known baseline failures.

## Apprentice shell, table data, onboarding documents (2026-11-10)

**Tutor display rule (every table).** Show the learner's NAMED tutor (tutor_allocation); if none, the programme
tutor(s) labelled "(programme)"; if neither, an amber "No tutor" chip. SQL: `tutorsDisplaySql` / `noTutorSql`
(`queries/apprenticeship/tutors.ts`); UI: `components/shared/tutor-cell.svelte` + `tutorNames()`. The portfolio
Tutors dialog still manages NAMED tutors only (`getEnrolmentTutors` filters out the programme fallback).

**Tables.** To mark: + Tutor, Task (title + due), Waiting. Learners: email, start → planned end, Tutor (rule),
Onboarding approved/required, filters `noTutor=true` and `onboarding=incomplete`. Evidence tab: Marked by / on. OTJ
tab: By. Reviews: signer names + dates, Next review. Plan assignees: tutor + overdue count. Programmes: Tutors.
Gateway: who ticked / confirmed and when.

**Apprentice shell.** A learner with any apprenticeship enrolment (`myApprenticeshipApi.hasAny`, awaited in the
`/lms` layout) gets `apprenticeNavConfig` (`lms-navigation.ts`) instead of the course sidebar: Dashboard ·
Onboarding (badge x/y) · Units & criteria · Evidence · Tasks · Reviews · Off-the-job · Gateway · Messages · My
courses (only if they also have course enrolments) · Settings. `/lms` and post-login land on `/lms/apprenticeship`
(apprentice dashboard). Section routes `/lms/apprenticeship/{onboarding,units,evidence,tasks,reviews,otj,gateway}`
render the existing portfolio tab components for the current enrolment (switcher when several; per-viewer
localStorage). Learners without an apprenticeship see the unchanged course sidebar.

**Onboarding documents (migration 0032).** `appr_onboarding_doc_type` (org-configurable, programme-scoped or all,
required, allow "I don't have this", order, active; 9 defaults seeded on first read under an advisory lock) and
`appr_onboarding_doc` (one slot per enrolment + type; SUBMITTED | APPROVED | REJECTED). Complete = every active
required applicable type APPROVED (computed on read). Access: admin everything; learner self (upload / replace /
withdraw until APPROVED; sees own files); tutor STATUS ONLY (no files, no writes); else 404. File keys are prefixed
per enrolment + type and must be live `appr_upload` rows for the learner (key-injection guard); dropped files go to
the clean-up job. Review is optimistic on the status the reviewer saw (409 if stale); reject needs a reason.
Notifications: `appr.onboarding.submitted` (admins), `.reviewed` (learner), `.complete` (named tutors + admins, once,
on the incomplete → complete transition). Admin: portfolio Onboarding tab; Apprenticeships › Settings › Onboarding
documents (types in use can only be deactivated). Endpoints under `/apprenticeship`: `GET|DELETE|PUT
/enrolments/:id/onboarding[/:docTypeId]`, `POST .../presign`, `.../:docTypeId/review`, `.../:docTypeId/download`,
`GET|POST /onboarding-types`, `PATCH|DELETE /onboarding-types/:typeId`, `PUT /onboarding-types/order`.

## Round 2 — Deploy 3 (2026-11-11): IQA sampling, summary dashboard, PDF portfolio

**IQA sampling (migration 0033).** `appr_iqa_sample` (one per evidence, unique): assessor = `appr_evidence.reviewed_by`
at sampling time, outcome PENDING | AGREE | DISAGREE, feedback, decided by / at, acknowledged at.
`appr_settings.iqa_target_pct` (default 10). A DISAGREE NEVER changes the evidence status (refer it from the portfolio
if needed). Admin › Apprenticeships › **IQA**: target editor; coverage per assessor (accepted, sampled, %, pending /
agree / disagree, awaiting acknowledgement) and per unit (accepted evidence mapped to the unit's criteria); % and the
Suggest quota count only samples whose evidence is still ACCEPTED, so a later referral frees the slot. **Suggest
sample**: per assessor ceil(accepted × target%) − already sampled, random unsampled ACCEPTED evidence, capped at `max`;
preview first, and Confirm sends the previewed `evidenceIds` (re-checked server side) so what is saved is what was
shown. Manual "Sample for IQA" in the evidence sheet (ACCEPTED or REFERRED evidence with a reviewer; 409 if already
sampled). Decide is optimistic on outcome + `decided_at` the admin saw (409 = changed by someone else; feedback
required for DISAGREE) and notifies the assessor (`appr.iqa.outcome`, not when they decided it themselves); each save
resets the acknowledgement. The assessor acknowledges the decision they saw (`decidedAt`, 409 if it changed since) from
the evidence sheet or Caseload › Apprenticeships › **IQA feedback**. Delete only while PENDING. Access: admin
everything; tutor only samples where they are the assessor (+ the sample on evidence of a learner they reach);
learners never (404); managers none. Endpoints under `/apprenticeship`: `GET /iqa/coverage`, `GET|POST /iqa/samples`,
`POST /iqa/suggest`, `POST /iqa/samples/:sampleId/{decide,acknowledge}`, `DELETE /iqa/samples/:sampleId`,
`PUT /iqa/target`, `GET /evidence/:evidenceId/iqa`.

**Summary dashboard.** Admin › Apprenticeships › **Summary** (org, optional programme) and Caseload › Apprenticeships ›
**Summary** (tutor reach). `GET /apprenticeship/summary`: learner status split, OTJ status split + minutes, to mark,
evidence and task counts, overdue tasks (top 10), overdue / upcoming (14 days) reviews, gateway chips, onboarding
incomplete, IQA pending / awaiting acknowledgement (a tutor: their own as assessor). Counts come from the learners-list
rows and rules, so they always equal the lists (verified locally). Learners 403.

**PDF portfolio.** `GET /apprenticeship/enrolments/:id/portfolio-report` (admin, tutor in reach, learner self; else
404; audit `appr.portfolio.report`) → one JSON payload; the dashboard renders it with jsPDF
(`utils/portfolio-pdf.ts`, loaded on click): learner + programme, tutors, progress / OTJ / GLH, units with criteria
met, evidence list (file NAMES only), tasks, progress reviews with signatures, gateway + EPA. No IQA data, onboarding
files, storage keys or URLs. "Download PDF" on the staff portfolio and the apprentice dashboard.

Verified locally: API suite 1146 pass / 15 known baseline failures; IQA + summary unit tests; local E2E 43 checks
(access matrix, suggest preview / confirm, stale decide / acknowledge, notification once, summary = list counts,
report scoping); browser: Summary, evidence IQA panel, 14-page PDF. Also fixed: onboarding "I don't have this"
checkbox crashed the Onboarding tab (`bind:checked` on an unset draft).

## Unit achieved dates, unit date order, per-task plan assignment (2026-11-17)

**Unit achieved date.** A criterion's met date = `reviewed_at` (fallback `updated_at`) of the Nth-earliest ACCEPTED
evidence mapped to it (N = required count); a unit's achieved date = the latest criterion date, only when every
criterion is met and the unit has at least one. Derived on read (`criterionAchievedAt` / `unitAchievedAt` in
`apprenticeship-progress.ts`, dates from `listCriterionAcceptedDates`), never stored, so refer / reopen / added
criteria self-correct. Shown in the Achieved tab, Units tab, CSV (end columns "Criterion met on", "Unit achieved on",
Europe/London dates) and the PDF.

**Unit order.** `loadPortfolio` sorts each qualification's units with `sortUnitsBySchedule`: dated first by
start (or target) date, then target date, then programme order; undated last. Every view (staff tabs, criteria map,
evidence picker, apprentice Units page, CSV, PDF) follows; date edits and Spread return the re-sorted portfolio.

**Task plans — per-task assignment (migration 0034 `appr_task.due_manual`).** Assign the whole plan or chosen tasks
to one or many learners (ad-hoc multi-select with search / tutor / start-month / "missing these tasks" filters; no
saved groups). Assignment state = the `appr_task` row; "whole plan" is derived (learner holds every current item).
Re-assigning is idempotent (no duplicate, no extra alert); one `appr.task.assigned` per learner per call. Optional
"Due date for this batch" sets `due_manual` (also set when staff hand-edit a plan task's due date; clearing it
returns to the rule) — sync and start-date rebase never overwrite a manual due date. The dialog checks the batch
date against each receiving learner's start date before sending. Unassign (whole or chosen tasks) removes only
Planned tasks with no evidence and reports what was kept. New task: "Also give to the N learners who have the whole
plan" (ticked by default); edit: "Update N learners who haven't started it" (ticked). Archived / out-of-window plans
refuse assignment. Every plan write locks the plan row first; bulk inserts are chunked (500). Plan pages stay
admin-only; tutors use "Add from plan" on the portfolio Tasks tab of a learner they reach
(`GET /apprenticeship/tasks/enrolments/:id/plan-items`, `POST …/tasks/from-plan`). Learners: 403.
Verified: API 1226 pass / 15 known baseline failures; independent review (no HIGH; 3 MEDIUM + 3 LOW fixed); local
E2E 18/18 + re-test of the fixes.

## Apprenticeship Standard, diploma↔standard pairing, dual enrolment, OTJ log, withdraw (2026-11-18)

Branch `feat/appr-standard` (commits 3d51841e, 70c16bf0, 8e5a70fe + uncommitted Deploy 5 and Phase 6). Plan:
`~/.claude/plans/gecko-standard-plan.md` (owner decisions in its §14). All migrations additive.

**Three products, one workspace.** (1) Regular courses (unchanged). (2) Apprenticeship diploma. (3) Apprenticeship
standard. Apprentice and regular learner are the same account; "apprentice" only means an `appr_enrolment` row exists.
The Apprenticeships workspace shell (header band + tabs, admin and tutor) groups the apprenticeship pages; the
new-course modal has a separate "Apprenticeship programme" card (opens `programmes?new=1`).

**Programme type and pairing (0035).** `appr_programme.type` (`DIPLOMA` default | `STANDARD`) and
`paired_programme_id` (stored on the diploma). Rules, service-enforced: same level (`apprLevelNumber` parses the
free-text level, first digit 1-8; both sides need a non-null equal number), standard is ACTIVE in the same org, many
diplomas may share one standard, each diploma pairs to at most one. Guards (409/400): changing or clearing the pair
while learners hold linked enrolments, archiving a paired standard, a level change that breaks a pair.
`GET /programmes/:id/pair-candidates` lists same-level active standards.

**Unit import.** CSV or XLSX (parsed in the browser with `read-excel-file`, lazy-loaded; the server only sees rows),
downloadable templates, unit preview and warnings in the import response. Ref-collision fix: a standard whose
criterion codes repeat across units (plain `1.1` in every unit) no longer updates unit 1's criterion from unit 2.

**Carrier/component model (0036).** A learner on both has two enrolments (own dates, units, status, progress).
The first is the carrier; the second sets `primary_enrolment_id` to it (partial unique index: one component per
carrier). Learner-level data lives on the carrier only: reviews, onboarding, contracted hours / OTJ override, OTJ logs
and OTJ cache, gateway/EPA, GLH log of the apprenticeship. Evidence, tasks, unit dates and progress stay per
enrolment. Maintenance back-fills (first review etc.) skip components. The learners list folds a pair into one row
with an overall roll-up (`apprenticeshipRollup`).

**Enrolment (admin only).** `POST /apprenticeship/enrolments/apprenticeship` creates 1-2 enrolments in one
transaction under a per-learner advisory lock; the carrier is the diploma when both are created together.
`GET /enrolments/learner-check?learnerId|email`; `POST|DELETE /enrolments/:id/link` (unlink refused with cross-mapped
evidence or OTJ logs on the component). Rules (also applied to legacy `POST /enrolments`, which auto-links): at most
one open diploma + one open standard per learner (open = not achieved, not withdrawn); if both, the diploma's pair
must be that standard. Legacy unrelated double enrolments are left alone. Wizard: 3 steps (learner, programmes,
tutor + hours); new learner's temp password shown once.

**Access.** `canAccessLearner` and `tutorReachSql` extend a tutor's reach across a linked pair (programme tutor of
either half). Unlinked rows behave as before; learners self only; managers none.

**Cross-mapped evidence (0037 release).** One upload may map to criteria in both qualifications. Counting moved from
`evidence.programme_id` to criterion -> qualification -> programme, so each half counts the learner's accepted
evidence mapped to its own criteria (identical for unlinked learners). Every write recomputes both halves under one
ordered pair lock. UI: Diploma/Standard tabs in the criteria picker, non-blocking "map to its criteria too?" prompt,
"Also counts towards" chip, "From Diploma|Standard" chip, reviewer banner ("decision applies to every mapped
criterion"). `appr.evidence.submitted` reaches tutors of both halves (deduped); the review notification names both.

**OTJ log (0037, `appr_otj_log`).** Not criterion-bound; always on the carrier. Statuses SUBMITTED, VALIDATED,
REJECTED (note required). Learner adds (always SUBMITTED), edits/deletes own while SUBMITTED, edits a REJECTED one to
resubmit; staff in reach add (may add as VALIDATED), validate/reject, delete non-validated; only admin reopens a
VALIDATED log. Learners are blocked after gateway confirmed. Carrier cache `otj_minutes` = OTJ-flagged accepted
evidence minutes of both halves + VALIDATED logs with `is_otj`, recomputed in the same transaction. Endpoints:
`GET /enrolments/:id/otj`, `POST /enrolments/:id/otj-logs`, `PATCH|DELETE /otj-logs/:logId`,
`POST /otj-logs/:logId/review` (409 on stale `expectedStatus`), `GET /otj-logs` (staff To-mark queue). Page shows
Current / Expected / Required / completion, merged log + evidence table.

**Gateway/EPA.** One per apprenticeship: AUTO_UNITS sums units across both halves (withdrawn excluded); an achieving
EPA sets `achieved_at` on both halves, a fail clears both. Summary counts a pair once; IQA coverage is by criterion
programme.

**Summary / report / PDF.** Summary has a programme-type filter, "Learners on both" and tiles linking to filtered
lists. Portfolio PDF is per qualification and adds an off-the-job log section (file names only, as before).

**Withdraw / reinstate (0038).** `POST /enrolments/:id/withdraw` (admin; body scope `THIS` default | `BOTH`, optional
reason) and `POST .../reinstate`. THIS freezes that enrolment: it leaves the roll-up and gateway count, the partner
carries on; a withdrawn carrier stays writable while its component is active (it holds reviews/OTJ/onboarding/gateway).
BOTH closes the apprenticeship (a lone enrolment is always closed). Evidence mappings are kept; its criteria are
hidden from the evidence picker. Write guard `assertEnrolmentWritable` (409 "This apprenticeship has been withdrawn")
in evidence, tasks, reviews, OTJ, onboarding services; the learner still reads. Learners list has a state filter
(active / achieved / withdrawn). Task-plan bulk assign, unassign and sync skip withdrawn learners (counted as
`withdrawnSkipped`, no error). Withdrawn halves do not block a new enrolment.

**Phase 6 notices.** Create-learner dialog calls `learner-check` and shows "Already an apprentice on ..." (also on the
email-exists 409) with two choices: continue with this account (warned) or create a separate profile with a
different email. Learner management gains a derived Course / Apprentice / Both "Kind" column and chip filter
(`kind` on `GET /organization/management/learners`, read-only, no data change).

**Migrations (all additive).** 0035 `appr_programme.type`, `paired_programme_id` + index; 0036
`appr_enrolment.primary_enrolment_id` + partial unique index; 0037 table `appr_otj_log` + 2 indexes; 0038
`appr_enrolment.withdrawn_at`, `withdrawn_by`, `withdrawal_reason`. No backfill, defaults keep existing rows
standalone DIPLOMA / active.

**Rollback.** Redeploy the previous build: it ignores the new columns and table (optionally drop them). Caveat: once
cross-mapped evidence exists, old code stops counting it for the counterpart (progress under-reports, no data lost);
run `recomputeProgramme` for affected programmes before rolling back and again after redeploying.

**Known limitations.**
- A failed new-learner enrolment can leave an orphan account (user created before the enrolment transaction).
- Existing cross-mappings stay editable after a qualification is withdrawn (only new picks are hidden).
- The To-mark type filter is client-side on the loaded page, so it does not search beyond that page.

## Resources — learning resources + workbooks (2026-11-24, migration 0039)

Both Diploma and Standard programmes can hold **resources**, per unit or programme-wide ("General").

- **LEARNING** (PDF or .docx) — view only. Learners open them in an on-page viewer (pdf.js canvas / docx-preview,
  watermark, no context menu/copy/print). Enforced server-side: `POST /apprenticeship/resources/:id/download` answers 403
  for a learner on LEARNING; `GET /:id/content` streams inline from the API (no storage URL reaches the browser,
  `Cache-Control: private, no-store`, `nosniff`, `CSP: sandbox`). Not DRM — screenshots remain possible.
- **WORKBOOK** (pdf/doc/docx/xlsx/pptx) — downloadable (5-min attachment presign). "Upload completed workbook" opens the
  normal evidence form prefilled (title, type, non-binding suggested criteria across units and both halves of the pair)
  and stores `appr_evidence.resource_id`. Marking is unchanged (To mark). Learner status per workbook:
  Not started / Viewed / Downloaded / Submitted / Referred / Accepted (derived from activity + latest evidence).
- Tables: `appr_resource`, `appr_resource_criterion` (suggested criteria, cascade), `appr_resource_activity`
  (view/download; only downloads set `last_version`). Replacing a file bumps `version`; learners who downloaded an older
  version see "Updated". Old key → `appr_upload.removed_at` → cleanup job. `listReferencedUploadKeys` includes resources.
- Access: admin writes; tutors read (content needs programme-tutor or learner reach); learners see ACTIVE resources of
  their pair; **withdrawn half = no access**; other org 404. Archived = hidden from learners, evidence still works.
  Delete only when no evidence references it (else archive). WORKBOOK→LEARNING blocked while used as evidence.
- Notifications: `appr.resource.added`, one per save batch, deduped per resource for 24h (Redis `appr:resnotify:{id}`).
- UI: programme setup → Resources (General card + per-unit block, add/bulk add/replace/move/reorder/archive, preview as
  learner); learner sidebar **Resources** (`/lms/apprenticeship/resources`) + unit page Resources card; staff portfolio
  **Resources** tab. API: `apps/api/src/routes/apprenticeship/resources.ts`, service `services/apprenticeship/resources.ts`.

## Pearl-port follow-through + named-tutor / scope rules (2026-12-07)

Pearl's generic fixes were applied to the apprenticeship module as separate commits (port §8; branch `port/pearl-2026-11`).

- **Never-silent errors (§8.1).** `features/apprenticeship/api/call.ts` routes every failure through the shared
  `normalizeErrorMessage` (zod issues, `{error}`, `{message}`, JSON-text, HTML error pages) so a failed save always shows a
  reason; the Gecko 429 message (`RATE_LIMIT_MESSAGE`) is kept, including for a 429 *response*. Raw responses (CSV
  exports) use `responseFailureText`; `programmes.svelte.ts` uses the shared `errorText`.
- **Uploads (§8.2).** Evidence + onboarding uploads send `resolveUploadType(name, reported)` (documents get the type their
  extension implies when the browser reports ''/generic; images/video untouched) and a failed storage PUT gives a readable
  reason (`uploadFailureText`: too large / link expired / connection / storage down). Resource uploads already derived
  the type from the extension and now share the same error text. The 512 MiB presign cap (`APPR_UPLOAD_MAX_BYTES`) is unchanged.
- **Text limits (§8.3).** `packages/utils/src/validation/apprenticeship/text.ts` (`boundedText`, `tooLongMessage`) gives every
  free-text field a readable over-limit message ("Feedback is too long (maximum 20,000 characters)"); every limited
  textarea shows a live `n / max` counter (`components/shared/char-count.svelte`). Evidence/marking notes, onboarding
  review notes and IQA feedback are now **20,000** (`APPR_FEEDBACK_MAX`, `APPR_IQA_FEEDBACK_MAX`; were 5,000 — columns are
  `text`, no migration, nothing shrinks). Progress-review text stays 10,000; OTJ details 4,000 / note 2,000; gateway note 500.
- **Named, deep-linked notifications (§8.5).** `appr.evidence.accepted|referred`, `appr.otj.reviewed`,
  `appr.onboarding.reviewed`, `appr.review.sign` and `appr.iqa.outcome` now record `actor_id` (no migration; 0043 added the
  column) and the bell reads "<Name> accepted your evidence — …". Rows with no actor keep the old generic wording.
  **Privacy rule for staff-facing rows** (evidence to mark, OTJ to validate, task/review due, gateway ready, onboarding):
  a TUTOR sees the learner's name only while the learner is currently theirs — a whole-learner (unscoped) allocation or an
  assigned programme (`listEnrolmentIdsReachableByTutor`, same SQL as `tutorReachSql`); otherwise the generic text. Admins see names.
  Deep links are unchanged (portfolio tab / evidence sheet).
- **Tables (§8.8).** Learners, To mark (OTJ + evidence), Programmes, Task plans and IQA tables: low-priority columns collapse
  below xl/2xl (their data moves into the name cell on Learners), emails truncate with a title, the Actions column is pinned
  right (`ui:sticky ui:right-0`), and rows with several actions show one primary button plus a ⋮ menu
  (`components/shared/row-menu.svelte`). Check at 1280 / 1024 / 390 in the browser.
- **Verified already in place (no change):** §8.4 (no apprenticeship route enqueues a job, the only timer is a one-shot
  retry countdown), §8.6 (the apprentice "Your tutor" card has Message + `EmailContact` for NAMED tutors only; `email` is
  sent for allocated tutors only), §8.7 (`canAccessLearner`, `tutorReachSql`, the learners list scope, the bell fan-out and
  the maintenance scans all use `unscopedOnly` / `scoped = false`; programme tutors reach their programmes; role 5 never counts).

**Named tutor vs scope.** The apprentice's named tutor is a *whole-learner* `tutor_allocation` (`scoped = false`).
`addNamedTutor` widens any pre-existing course-scoped link; Manage courses never scopes or removes a named tutor, and a one-course switch is blocked
for apprentices. A tutor scoped to a single regular course gets **no** apprenticeship access or `appr.*` alerts.
See `ACCESS.md` §8.2a.

## 2026-12-21 — Round 3

Branch `feat/appr-round3` (from `5895e784`). One additive migration (**0045**); no status values changed.

- **Optional learner criteria.** A learner may submit evidence with no criteria (`criterionIds` max 500, no min).
  Staff still need **at least one** criterion to **Pass** (ACCEPTED); Refer needs none. Learner form label is
  "Criteria (optional)".
- **Tutor feedback documents.** Staff can attach up to 5 files when marking (review panel: files → criteria →
  "Your feedback" card → Refer/Pass; buttons disabled while uploading) and add/replace them after the decision.
  - `POST /evidence/presign` with `purpose=FEEDBACK` (staff only; keys `…/{evidenceId}/feedback/{file}`).
  - `PUT /evidence/:id/feedback-files` (after a decision; writes an audit note). Review `feedbackFiles` undefined = keep.
  - Download via the existing `/evidence/download` (signs files ∪ feedback files). Learner files are never stored under `/feedback/`.
  - Evidence detail returns `feedbackFiles`; list rows return `feedbackCount` (feedback chip). Resubmitting keeps earlier feedback.
  - Learner sees a **Tutor feedback** card at the top of the evidence sheet.
- **Wording.** Accept is now **Pass** / "Passed" in labels, chips and notification text only; `ACCEPTED` / `REFERRED` unchanged.
- **History & comments.** The evidence notes list is one "History & comments"; the review box says "Feedback to the
  learner"; the Audit-note checkbox is removed.
- **Progress-review documents.** Up to 10 files per review, visible to and downloadable by the apprentice.
  - `POST /reviews/:id/presign` (keys `…/{learnerId}/reviews/{reviewId}/{file}`), `PUT /reviews/:id/files`
    (any status except CANCELLED; bypasses the `updateReview` locks), `POST /reviews/:id/download`.
  - Learner review payload is a whitelist (no staff-only fields). Removed uploads cannot be re-attached; a review draft is kept on upload.
- **Tutors.** Admin **Apprenticeships › Tutors** tab with a 3-step **Add tutor** flow (details → programmes → learners;
  email off shows the login), a **Tutors card** in programme setup, and the enrol wizard filters to programme tutors
  with "+ Add tutor". API: `GET /apprenticeship/tutors`, `GET|PUT /programmes/:id/tutors`, `GET /tutors/assignable-learners`.
  The org Tutors page stays.
- **Portfolio tabs.** Progress (overview + units accordion + criteria map/achieved) · Evidence · Tasks · Resources ·
  OTJ · Reviews · More (Gateway, Onboarding). Old `?tab=` links redirect. Dead `add-learner-dialog` and
  `pages/my-apprenticeship.svelte` deleted. "Summary" is renamed **Learner progress**.
- **Resources.** Staff resource row menu has **Download** (staff only).
- **Notifications.** New `appr.evidence.feedback` (feedback added after a decision) and `appr.review.document`
  (review document added); staff-facing privacy gate unchanged.
- **Migration 0045** (additive): `appr_evidence.feedback_files jsonb '[]'`, `appr_review.files jsonb '[]'`.
  `listReferencedUploadKeys` now covers both, so upload clean-up never deletes live documents.
- **Sweep fixes.** IQA feedback page crash; withdrawn learners get a read-only UI plus API guards on IQA, onboarding
  and evidence-note writes; gateway EPA permission; To-mark type filter is server-side; learner "Add evidence" and
  empty-criteria handling; load/error states; confirm dialogs on destructive actions; IQA stays admin/IQA + assessing
  tutor (learner-403 regression tests added).
