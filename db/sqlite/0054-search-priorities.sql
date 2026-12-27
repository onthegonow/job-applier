-- What matters most to the person in a job, in one row: their own ranking, the weights made from it
-- and what they said about each factor. No row means that nothing is weighted.
CREATE TABLE job_applier_search_priorities (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- Null when the person gave weights instead of a ranking.
  ranking_json TEXT,
  weights_json TEXT NOT NULL,
  preferences_json TEXT NOT NULL,
  saved_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
-- How well each open job fits, by factor. The total is arithmetic on the factors and the weights.
CREATE TABLE job_applier_job_scores (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES job_applier_jobs(job_id) ON DELETE CASCADE,
  -- The jobs that are judged together, in one run.
  batch TEXT NOT NULL,
  -- What the job is judged on now, and what the saved factors were judged on. While they differ,
  -- the job waits for its run.
  input_hash TEXT NOT NULL,
  scored_hash TEXT,
  factors_json TEXT,
  total REAL,
  scored_ms INTEGER
);
CREATE INDEX job_applier_job_scores_batch ON job_applier_job_scores(batch);
