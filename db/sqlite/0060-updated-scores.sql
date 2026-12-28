-- Shows that a score changed because the job's facts did. The input hash also covers the résumé and
-- the person's wishes, so what is known about the job itself has a hash of its own: now, and when
-- the saved factors were judged.
ALTER TABLE job_applier_job_scores ADD COLUMN facts_hash TEXT;
ALTER TABLE job_applier_job_scores ADD COLUMN scored_facts_hash TEXT;
-- The total before it, until the total changes again.
ALTER TABLE job_applier_job_scores ADD COLUMN previous_total REAL;
