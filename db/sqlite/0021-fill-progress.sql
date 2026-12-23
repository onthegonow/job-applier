-- Only page positions, status codes and timestamps. Never store answers or tool output here.
ALTER TABLE job_applier_codex_runs ADD COLUMN progress_json TEXT;
