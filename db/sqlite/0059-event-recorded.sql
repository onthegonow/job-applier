-- News is judged by when the app recorded an event, because mail can be read days after it was
-- sent. An added column cannot have the current time as its default, so the table is built anew.
-- Nothing refers to it with a foreign key.
CREATE TABLE job_applier_events_new (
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
  reviewed INTEGER NOT NULL DEFAULT 0,
  recorded_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  -- Found by the first read of a mailbox, which reaches back 60 days. It is no news.
  backfill INTEGER NOT NULL DEFAULT 0
);
-- When an earlier event was recorded is not known. Its own time keeps old ones from becoming news.
INSERT INTO job_applier_events_new
  (sequence, event_key, mailbox, message_id, thread_id, job_id, contact, kind, summary, occurred_at, reviewed, recorded_at)
  SELECT sequence, event_key, mailbox, message_id, thread_id, job_id, contact, kind, summary, occurred_at, reviewed, occurred_at
  FROM job_applier_events;
DROP TABLE job_applier_events;
ALTER TABLE job_applier_events_new RENAME TO job_applier_events;
CREATE INDEX job_applier_events_thread ON job_applier_events(mailbox,thread_id);
CREATE INDEX job_applier_events_job ON job_applier_events(job_id,sequence);
-- Where the first read of this mailbox ends. It stays when that read goes on in a later check.
ALTER TABLE job_applier_inbox ADD COLUMN backfill_until INTEGER;
