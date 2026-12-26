-- A browser worker may ask the app for leave while it works. The handler's name and the IDs it
-- decides from are stored with the task, never private text.
ALTER TABLE job_applier_assistant_tasks ADD COLUMN step_handler TEXT;
ALTER TABLE job_applier_assistant_tasks ADD COLUMN step_context TEXT;
-- Work that changes something outside is handed out once. After that it is never asked again.
ALTER TABLE job_applier_assistant_tasks ADD COLUMN single_claim INTEGER NOT NULL DEFAULT 0 CHECK (single_claim IN (0,1));
-- The worker did not have the browser or mail tools that the task needed.
ALTER TABLE job_applier_assistant_tasks ADD COLUMN tool_missing INTEGER NOT NULL DEFAULT 0 CHECK (tool_missing IN (0,1));
