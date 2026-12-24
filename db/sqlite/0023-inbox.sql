CREATE TABLE job_applier_inbox (
  mailbox TEXT PRIMARY KEY NOT NULL,
  cursor_ms INTEGER NOT NULL DEFAULT 0,
  lease_id TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  last_attempt INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE TABLE job_applier_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  mailbox TEXT,
  message_id TEXT,
  thread_id TEXT,
  job_id TEXT,
  contact TEXT,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  reviewed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX job_applier_events_thread ON job_applier_events(mailbox,thread_id);
CREATE INDEX job_applier_events_job ON job_applier_events(job_id,sequence);
CREATE TABLE job_applier_subscribers (
  session_id TEXT PRIMARY KEY NOT NULL,
  last_sequence INTEGER NOT NULL DEFAULT 0
);
