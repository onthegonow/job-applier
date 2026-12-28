-- The workflow run that waits for a task to end, so that it can be told at once.
ALTER TABLE job_applier_assistant_tasks ADD COLUMN waiter_run_id TEXT;
