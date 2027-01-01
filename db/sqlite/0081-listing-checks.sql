-- What the app last saw on a job's own page: whether one can still apply. One row for each job that
-- was looked at. It starts empty, and no other table changes.
CREATE TABLE job_applier_listing_checks (
  job_id TEXT PRIMARY KEY NOT NULL,
  checked_ms INTEGER NOT NULL,
  -- `gone`: there is no such page, or it shows another job. `unknown`: the page did not tell.
  result TEXT NOT NULL CHECK (result IN ('open','closed','gone','unknown')),
  -- The few words of the page that say so.
  evidence TEXT NOT NULL,
  -- Looks in a row that could not tell.
  tries INTEGER NOT NULL DEFAULT 0
);
