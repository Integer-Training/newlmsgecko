-- Apprenticeship scalability audit (D1-06): index foreign keys / filters that large appr_ tables lacked, so
-- profile/unit/enrolment deletes and cascades stop seq-scanning (e.g. 500k appr_evidence rows).
-- Plain CREATE INDEX IF NOT EXISTS, not CONCURRENTLY: drizzle-kit migrate wraps migrations in a transaction
-- (CONCURRENTLY is not allowed there) and the production appr_ tables are still tiny, so the brief lock is negligible.
CREATE INDEX IF NOT EXISTS "idx_appr_enrolment_unit_unit" ON "appr_enrolment_unit" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appr_evidence_programme" ON "appr_evidence" USING btree ("programme_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appr_evidence_reviewed_by" ON "appr_evidence" USING btree ("reviewed_by");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appr_evidence_created_by" ON "appr_evidence" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appr_otj_log_learner" ON "appr_otj_log" USING btree ("learner_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appr_resource_activity_enrolment" ON "appr_resource_activity" USING btree ("enrolment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appr_task_plan_item" ON "appr_task" USING btree ("plan_item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appr_task_criterion_criterion" ON "appr_task_criterion" USING btree ("criterion_id");