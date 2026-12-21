-- Gecko Apprenticeships round 3: reviewer feedback files on evidence + attached files on progress reviews.
-- Additive only; existing rows read '[]'. IF NOT EXISTS makes each statement a no-op on a database that already has it.
ALTER TABLE "appr_evidence" ADD COLUMN IF NOT EXISTS "feedback_files" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "appr_review" ADD COLUMN IF NOT EXISTS "files" jsonb DEFAULT '[]'::jsonb NOT NULL;
