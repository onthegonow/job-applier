-- A workflow run that has the browser. A run that is over, or whose task waits in the queue for
-- a worker, holds no seat, so nothing here is released or timed.
CREATE TABLE job_applier_browser_seats (
  run_id TEXT PRIMARY KEY NOT NULL,
  taken_ms INTEGER NOT NULL
);
