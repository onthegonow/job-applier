-- Text tasks and their answers. A desktop assistant claims the waiting ones; a provider that
-- answers at once stores only the outcome. The prompt and schema are cleared with the answer,
-- the answer once it is saved elsewhere, and all of them when the task fails or is cancelled.
-- Only a hash of the claim token is kept.
CREATE TABLE job_applier_assistant_tasks (
  task_id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  -- The workflow run that waits for the answer. When the run is over, so is the task.
  run_id TEXT,
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting','claimed','answered','failed','cancelled')),
  prompt TEXT,
  answer_schema TEXT,
  answer TEXT,
  deadline_ms INTEGER NOT NULL,
  claims INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  parts_read INTEGER NOT NULL DEFAULT 0,
  claim_hash TEXT,
  claim_session TEXT,
  claim_ms INTEGER,
  announced_ms INTEGER,
  error_code TEXT,
  error_message TEXT,
  error_effects TEXT CHECK (error_effects IN ('none','possible')),
  resume_ms INTEGER,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE INDEX job_applier_assistant_tasks_state ON job_applier_assistant_tasks(state,created_ms);
-- When the plugin, and the waiter in the chosen thread, last called in.
CREATE TABLE job_applier_assistant_seen (
  caller TEXT PRIMARY KEY NOT NULL,
  seen_ms INTEGER NOT NULL
);
