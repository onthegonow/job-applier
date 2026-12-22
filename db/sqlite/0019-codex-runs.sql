-- Only workflow state belongs here. Prompts, credentials and answers are not run metadata.
CREATE TABLE job_applier_codex_runs (
  request_id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES job_applier_applications(job_id),
  kind TEXT NOT NULL,
  document TEXT,
  thread_id TEXT,
  state TEXT NOT NULL,
  reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX job_applier_codex_active ON job_applier_codex_runs(job_id) WHERE state='running';
CREATE INDEX job_applier_codex_due ON job_applier_codex_runs(state, updated_at);
