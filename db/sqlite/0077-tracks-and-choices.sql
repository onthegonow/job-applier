-- A track is an initiative of the person: a name, a goal in their own words and, if they like, the
-- roles and industries it is about. Jobs are compared inside their track. No row means one list.
CREATE TABLE job_applier_tracks (
  track_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  goal TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  industries_json TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  -- Set when the person removed it, so that they can take that back.
  removed_ms INTEGER
);
-- What the person chose about a job, with how it stood at that moment. Rows are only added.
CREATE TABLE job_applier_job_choices (
  choice_id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES job_applier_jobs(job_id) ON DELETE CASCADE,
  -- 'archive' gives no reason. 'not_a_fit' and 'unavailable' do.
  kind TEXT NOT NULL CHECK (kind IN ('star','unstar','apply','archive','not_a_fit','unavailable','restore')),
  -- Null: in no track.
  track_id TEXT,
  place INTEGER,
  track_size INTEGER,
  total REAL,
  factors_json TEXT,
  -- What the app took from the choice. Null until it was read.
  reading_json TEXT,
  -- 1 for a choice from before choices were kept. Its scores are those of a later time.
  recovered INTEGER NOT NULL DEFAULT 0,
  at_ms INTEGER NOT NULL
);
CREATE INDEX job_applier_job_choices_job ON job_applier_job_choices(job_id);
-- The stars and applications there are. Archived jobs gave no reason, so nothing is kept for them.
INSERT INTO job_applier_job_choices (job_id, kind, recovered, at_ms)
  WITH listed AS (
    SELECT job_id, CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END AS state
    FROM job_applier_applications WHERE job_id IN (SELECT job_id FROM job_applier_jobs)
  )
  SELECT job_id, 'star', 1, unixepoch() * 1000 FROM listed
  WHERE state ->> 'selected' AND NOT coalesce(state ->> 'hiddenFromTracker', 0)
  UNION ALL
  SELECT job_id, 'apply', 1, unixepoch() * 1000 FROM listed
  WHERE (state ->> 'applied' <> '' OR state ->> 'status' = 'Applied')
    AND NOT coalesce(state ->> 'hiddenFromTracker', 0);
-- Why a score changed: the parts a job is judged on now and was judged on, and the last change with
-- the score before it. They replace the two hashes of the facts and the earlier total.
ALTER TABLE job_applier_job_scores ADD COLUMN parts_json TEXT;
ALTER TABLE job_applier_job_scores ADD COLUMN scored_parts_json TEXT;
ALTER TABLE job_applier_job_scores ADD COLUMN change_json TEXT;
ALTER TABLE job_applier_job_scores DROP COLUMN facts_hash;
ALTER TABLE job_applier_job_scores DROP COLUMN scored_facts_hash;
ALTER TABLE job_applier_job_scores DROP COLUMN previous_total;
