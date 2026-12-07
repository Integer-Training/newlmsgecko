# RUNBOOK — PearlLMS operations

Operational procedures for the live service (`https://learn.epearlacademy.com`, DigitalOcean droplet + Docker
Compose + Caddy; data on Supabase project `cvtmymxxjgjshrzsjxnj`). Companion to [DEPLOY.md](DEPLOY.md) (first-time
setup) and [HARDENING-PLAN.md](HARDENING-PLAN.md) (security register).

**This runbook is what you operate from.** The maintenance cadence (§7) is the recurring commitment.

---

## 1. Health checks

| Check | How | Healthy looks like |
|---|---|---|
| **API liveness** | `GET https://learn.epearlacademy.com/proxy/health` (or api `:3002/health` on the droplet) | `200 {"status":"ok","service":"api",...}` |
| **Site up** | `GET https://learn.epearlacademy.com/login` | `200`, valid TLS, login renders |
| **API readiness (monitoring only)** | `GET https://gecko.epearlacademy.com/proxy/ready` (or api `:3081/ready` in the container) | `200 {"status":"ok","checks":{"db":"ok","redis":"ok"}}`; `503` with the failing dependency marked `fail` |
| **Containers** | on droplet: `docker compose -f docker-compose.deploy.yaml ps` | all 5 (redis, api, jobs, dashboard, caddy) `healthy`/`Up` |
| **Migrations** | `docker compose -f docker-compose.deploy.yaml logs api \| grep -i migrat` | ran clean at last boot |

`/health` is an **unauthenticated liveness probe** (no DB/Redis call — a transient dependency blip must not page on
liveness). `/ready` (K6) runs `select 1` and a Redis `PING`, each bounded to 2s, and returns `503` if either fails. Use it for
an uptime/alert check only, **never** for a docker healthcheck or autoheal: a Supabase or Redis blip must page a human, not
restart a healthy api. Both return no PII and no secrets.

## 2. Monitoring & alerts  *(owner sets up at the DO dashboard — O5)*

Per the Step-1 confirmed budget (free tier): a **DigitalOcean Uptime check** on `https://learn.epearlacademy.com`
+ the `/health` probe, alerting **to the owner's email**.

**Setup (owner, DO console → Monitoring → Uptime):**
1. Create an Uptime check → target `https://learn.epearlacademy.com/login` (HTTPS, expect 200), 1-min interval.
2. Add a check → `https://learn.epearlacademy.com/proxy/health`, expect body contains `"status":"ok"`.
3. Alert policy → notify the owner + ops mailboxes (kept in the secrets folder, not in this public repo) on "check is down" and on
   "certificate expiring < 14 days".
4. **Fire-test once:** DO console → send test notification, OR on the droplet
   `docker compose -f docker-compose.deploy.yaml stop dashboard` for ~2 min → confirm the alert email arrives →
   `… start dashboard`. Record that the test alert was received (date + who witnessed).

## 3. Backups & storage durability  *(owner confirms at the Supabase dashboard — O4)*

Confirmed expectation (Step 1): **Supabase PITR** (Pro plan → 7-day point-in-time recovery) **plus a daily logical
backup with 30-day retention**. Storage objects rely on **Supabase Storage's own durability** (our buckets), with an
owner-approved periodic export only if the expectation requires more.

**Confirm/adjust (owner, Supabase dashboard → Database → Backups):**
- PITR enabled (needs Pro) — note the window; daily backups on, retention set to 30 days.
- Storage: buckets `documents`/`videos` (private) + `media` (public) exist; durability is Supabase-managed. If a
  periodic off-site export is wanted, the simplest honest version is a scheduled `supabase storage` object sync to
  a second bucket/provider — implement only if the owner asks.

## 4. Restore drill  *(scratch project — owner creates it; NEVER production)*

**Goal:** prove the backup is restorable, and time it. Restore **production → a scratch Supabase project**, verify a
checklist, then **delete the scratch project** and confirm deletion. No production writes; no restore-over-production.

**Procedure:**
1. **Owner** creates a throwaway Supabase project ("pearllms-restore-drill") and triggers a restore of the latest
   backup (or PITR to a chosen timestamp) **into that scratch project**. Note start/end time → **restore duration**.
2. Point a LOCAL app instance at the scratch DB: set `DIRECT_DATABASE_URL` / `DATABASE_URL` to the scratch
   connection strings in a local `.env`, then run the verification checklist below (reads only).
3. **Verification checklist** (scratch DB):
   - **Row counts** on key tables match production expectation (± backup lag): `profile`, `organizationmember`,
     `course`, `lesson`, `coursework_submission`, `coursework_result`, `tutor_allocation`, `user`, `session`,
     `account`, `audit_event`.
   - **One learner's journey intact** — pick a real learner id: their `organizationmember` row, `groupmember`
     enrolment(s), `coursework_submission` history, `coursework_result`(s), and completion state all present and
     internally consistent.
   - **Auth tables usable** — `user` + `account` (credential rows) + `session` present; a password-reset could be
     issued (Better Auth reads these).
   - **Storage sample** — restore/download a handful of `documents/` objects and open one through the
     locally-pointed app (presigned download) if practical.
4. **Time it** — record restore duration + checklist pass/fail.
5. **Delete the scratch project** (owner, Supabase dashboard) and **confirm it no longer lists**. Scratch held
   production data, so this deletion is mandatory and must be verified.
6. Record procedure, timings and evidence below.

**Drill record:**

| Date | Restore duration | Checklist result | Scratch project deleted (confirmed) | Witnessed by |
|---|---|---|---|---|
| _pending owner scratch project_ | | | | |

> Status: the drill **procedure is ready**; execution is owner-gated (requires an owner-created scratch Supabase
> project). Run it with the owner, then fill the row above. Re-run **quarterly** (see §7).

## 5. Deploy rollback

Deployed code is built from a commit on `origin/main` (DEPLOY.md invariant — no deploy-only patches). To roll back
to the previous known-good commit:

```bash
ssh root@<DROPLET_IP>              # ssh -i ~/.ssh/<deploy_key> root@<DROPLET_IP>
cd /opt/pearllms
git log --oneline -5               # find the previous known-good commit hash
git checkout <previous-good-hash>  # or: git reset --hard <hash>
docker compose -f docker-compose.deploy.yaml up -d --build   # rebuild from that commit
docker compose -f docker-compose.deploy.yaml ps              # confirm healthy
git rev-parse HEAD                 # RECORD the now-deployed commit
```

Then re-point `main` forward once the fix lands, and redeploy. **Migrations are forward-only** — a schema-changing
migration is not auto-reverted by a code rollback; if a bad migration is involved, restore via §4 to a pre-migration
point (coordinate with the owner). Prefer rolling **forward** with a fix for schema issues.

## 6. Incident basics

- **Who:** owner (Amandeep) is incident lead; Mokshith on comms. Escalate app/security issues here.
- **First moves:** (1) is it up? — §1 health checks. (2) Scope — one learner, one org, or everything? (3) Check
  `docker compose … logs -f api` / `… jobs` / `… dashboard` on the droplet.
- **Where logs live:** container stdout via `docker compose -f docker-compose.deploy.yaml logs [service]`. There is
  no external log aggregator (self-hosted, minimal). Logs are **PII-clean** (Step 6 sweep) — safe to read/share.
- **Correlation ids (Step 4):** every API error response carries `correlationId` (also the `x-correlation-id`
  response header); the full error is logged server-side keyed by that id. When a user reports "something went
  wrong (ref: …)", `docker compose … logs api | grep <correlationId>` finds the exact failure — no stack ever
  reached the user.
- **Data-exposure suspicion:** never expose one learner's data to another — if a report suggests cross-learner
  access, capture the correlation id, pull the log line, and check the relevant guard (`middlewares/guards/`).

## 7. Maintenance cadence  *(the recurring commitment — run from here)*

**Monthly:**
- `pnpm audit` across the workspace → triage new critical/high; patch smallest-first (Step-5 method), or add a
  documented exception to `FORK.md`. Refresh Docker base images (`docker/Dockerfile.*`) and rebuild.
- Watch upstream ClassroomIO for **security** advisories/commits (`git fetch upstream` →
  `git log upstream-baseline..upstream/main`); cherry-pick only security fixes, record in `FORK.md`.
- Confirm backups are running (Supabase dashboard) and the uptime monitor is green.
- Skim logs for anything unexpected; confirm no PII/secrets have crept into new log lines.

**Quarterly:**
- Perform the **restore drill** (§4) again — a backup you haven't restored is a belief, not a capability. Update
  the drill record.
- Review `HARDENING-PLAN.md` deferred items (e.g. the CSP `unsafe-eval` canary evidence, vitest/major dep bumps)
  and pick up any that have become low-risk.

**On every deploy:** confirm `git rev-parse HEAD` on the droplet == `origin/main`; run the smoke (login per role,
one upload, one marking, headers visible in dev tools, source link present).

## 8. Admin tasks — switching tutors and editing details

All three are **Admin only** (Managers, Tutors, Learners get 403). Access rules: `ACCESS.md` §8; message rule:
`COMMS-MODEL.md` D4; audit shape: `AUDIT.md` (`allocation.switched`).

| Task | Where | What happens |
|---|---|---|
| **Switch one learner's tutor** | Learners page → **Switch tutor** (or **Assign tutor** if none); Allocation page → **Switch** | One atomic swap (no "unallocated" gap). Replaces ONE tutor; a co-tutor stays. The old tutor loses access immediately (caseload, marking, messages — including their old thread) and their unread bell items about that learner are cleared, including apprenticeship (`appr.*`) alerts. The new tutor gets the to-mark queue and can **read** the old tutor's messages (read-only), then starts a fresh thread. Nobody is notified. Optional reason (≤300 chars, no personal details) goes into the audit row. |
| **Move many learners** | Tutors page → **Move learners** | Same as above for all or selected learners of one tutor, in one all-or-nothing transaction. Result shows moved / already-with-target / no-longer-allocated. One audit row per learner, sharing a `batchId`. Moves allocations only, not programme assignments. |
| **Edit a name** | Learners or Tutors page → **Edit details** | Updates `user.name` and `profile.fullname` together. Learners: enrolment PII fields are editable here too. **Email cannot be changed** (would break login). Admin/Manager accounts are not editable here (self-service). Past feedback keeps the tutor name it was written under. |

**Apprentices:** the tutor allocation is also the apprentice's **named tutor**. Switching or moving a learner makes the
new tutor the named tutor (they receive the apprenticeship alerts and sign reviews as "the tutor"). **Programme tutors**
(Tutor Management → Apprenticeships) are separate and are **not** changed: if the old tutor is also a programme tutor
they keep seeing and marking the apprentice, but get no alerts.

**Undo:** there is no undo button — switch the learner back (the original thread un-archives automatically).
**Errors you may see:** "no longer with that tutor — refresh" (409: someone switched first, or a double click);
"the selected tutor is not active" (400: activate the tutor first). The *old* tutor may be deactivated — that is the main use case.

**Who switched whom (read-only audit query):**

```sql
select occurred_at, actor_user_id, metadata
from audit_event
where action = 'allocation.switched'
order by occurred_at desc limit 50;
```

### Marking & feedback

- Tutor feedback text: up to **20,000 characters** (`MAX_FEEDBACK_LENGTH`, live counter on both feedback boxes).
- Feedback files (PDF, Word, PowerPoint; max 10 per version; per-file size = the document upload limit) can be attached to
  **drafts and finals** from both the tutor's learner page (`/caseload/<learner>`) and the course submissions grid. Each
  version keeps its own files; learner, allocated tutor and admin can open them (guarded download, short-lived links).
- A draft always needs written feedback (files alone are rejected). Only the latest unmarked version of each type is
  markable; a marked version can't be re-marked (409).
- After a **Refer**, a newer draft shows as *Draft* (gradeable) then *Draft feedback* for both tutor and learner; a **Pass**
  closes uploads and grading for that item.
- Every rejected request now shows its reason in the UI. To diagnose a "button does nothing" report on the server:
  `docker logs pearl-api | grep <path>` — validator 400s are NOT written to the Activity log (`system_event_log`).

### Managing a learner's courses and tutor per course  *(2026-12-01)*

**Admin only.** Access rules: `ACCESS.md` §8.1–8.3; flow: `ONBOARDING-MODEL.md` §12.

| Task | Where | What happens |
|---|---|---|
| **Add / change / remove a learner's course** | Learners page → row action **Manage courses** | Lists the learner's courses with a tutor each. **Add course** → choose the course (the current tutor is pre-selected; pick another if needed). **Remove** → confirm. **Save** applies the whole list at once. |
| **Tutor isn't in the list** | same dialog → **Add a tutor to this course…** | Adds an existing active tutor to the course team (`POST /organization/management/courses/:id/team`), then they can be chosen. |
| **Create a learner on several courses** | Learners page → **Create learner** | Repeat the *course + tutor* row; first row's tutor is the primary tutor. |

**Remove a course = withdraw, not delete.** The learner's work, marks, progress and certificate are kept (groupmember
role 3 → **5 WITHDRAWN**). They lose access and the course disappears from the People page. **Adding the course back
restores everything**; an invite or join link will **not** re-enrol them (403 "enrolment was withdrawn") — only this dialog does.

**Errors you may see:** "changed by someone else — refresh" (409: another admin saved first, or the page is stale — reopen
the dialog); "tutor is not on the team for <course>" (400: add them to the course first); "tutor is not active" (400);
"only a published course" (400). A "No tutor for this course" badge on a learner means every tutor of that learner is
scoped to other courses — assign one in Manage courses.

**Read-only SQL (run on the production DB via the Supabase SQL editor / MCP — SELECT only):**
```sql
-- how many tutor links are scoped to specific courses (0 before anyone uses Manage courses)
select count(*) from tutor_allocation where scoped;
-- the scoped links and their courses
select ta.id, ta.learner_id, ta.tutor_id, array_agg(tac.course_id) as courses
from tutor_allocation ta
left join tutor_allocation_course tac on tac.allocation_id = ta.id
where ta.scoped
group by ta.id, ta.learner_id, ta.tutor_id;
-- withdrawn course memberships (role 5 = WITHDRAWN)
select count(*) from groupmember where role_id = 5;
-- who withdrew / re-enrolled / re-scoped (ids only)
select occurred_at, actor_user_id, action, metadata
from audit_event
where action in ('enrolment.added','enrolment.withdrawn','allocation.scope_changed')
order by occurred_at desc limit 50;
```
Before the first release these should read **0 scoped rows and 0 withdrawn** (nobody has used Manage courses yet).

**Rollback (previous image).** Migration `0044` is additive and stays in place. The old code ignores `scoped`, so while it
runs **a scoped tutor would temporarily see ALL of that learner's courses**, and withdrawn learners stay hidden (their
role is no longer 3). So before rolling back, run the "scoped links" query above; if it returns rows, either roll forward
instead or tell the affected tutors. Do not delete `tutor_allocation_course` rows or role 5 to "clean up" — that would
re-expose or lose data.
