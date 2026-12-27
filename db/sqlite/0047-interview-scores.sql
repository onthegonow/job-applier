-- The checked scores of one interview's answers, and what to prepare for its next round. Scoring
-- again replaces the row. The revision is the transcript it was made from, and the run is the one
-- that saved it: a later run without a row of its own has not finished, or failed.
CREATE TABLE job_applier_interview_scores (
  interview_id TEXT PRIMARY KEY NOT NULL REFERENCES job_applier_interviews(id),
  revision TEXT NOT NULL,
  run_id TEXT NOT NULL,
  data_json TEXT NOT NULL
);
