-- The person's Pause for the whole app. The row exists while work is paused.
CREATE TABLE job_applier_pause (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  paused_ms INTEGER NOT NULL
);
-- What the Mac app last heard from the update server, so a browser tab can show it too.
CREATE TABLE job_applier_update (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  latest TEXT,
  notes TEXT,
  checked_ms INTEGER NOT NULL
);
-- Bug reports the person has sent: one for each error and version.
CREATE TABLE job_applier_bug_reports (
  report_key TEXT PRIMARY KEY NOT NULL,
  sent_ms INTEGER NOT NULL
);
