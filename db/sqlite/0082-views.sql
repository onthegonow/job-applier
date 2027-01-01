-- How the person chose to see a part of the app. It holds for every job.
CREATE TABLE job_applier_views (
  -- Names the view, never a job.
  name TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
);
