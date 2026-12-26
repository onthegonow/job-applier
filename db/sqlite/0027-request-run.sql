-- The workflow run that holds a request, so a repeated step recognises its own claim.
ALTER TABLE job_applier_codex_runs ADD COLUMN run_id TEXT;
