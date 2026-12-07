# Scalability baseline (Phase 0) - Gecko Programmes

Status: NOT YET MEASURED. The Phase 0 queries in `docs/SCALABILITY-PLAN.md` must be run read-only against the Gecko
Programmes production database by the owner before any scalability change is deployed, and the results recorded here.

Record, with the date and the deployed commit:

- Row counts: session, verification, groupmember, coursework_submission, notification, message, analytics_page_event,
  system_event_log, dead_letter_job, audit_event.
- Duplicate pending registrations (must be 0 before migration 0041 adds the partial unique index):
  `SELECT organization_id, email, count(*) FROM registration WHERE status = 'pending' GROUP BY 1, 2 HAVING count(*) > 1;`
- `pg_stat_statements` top 20 by calls and by total time.
- Database region, compute tier, pooler pool_size, max_connections, PITR on/off.
- Server memory, swap, disk and `docker stats` samples.

Targets after Phases A-J: org/plan/first-org queries per page view approach 0; identity queries per API request 3 -> 1;
session writes at most 1 per 45 s per session.
