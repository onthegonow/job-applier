-- One assistant request at a time for a job also held back text work. Now a job has one browser
-- request at a time, and one review at a time for each of its documents.
DROP INDEX job_applier_codex_active;
CREATE UNIQUE INDEX job_applier_codex_browser ON job_applier_codex_runs(job_id)
  WHERE state='running' AND kind<>'review';
CREATE UNIQUE INDEX job_applier_codex_review ON job_applier_codex_runs(job_id, document)
  WHERE state='running' AND kind='review';
