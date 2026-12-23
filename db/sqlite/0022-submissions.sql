-- Immutable application record, separate from the editable outreach and tracker data.
CREATE TABLE job_applier_submissions (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES job_applier_applications(job_id),
  submitted_at TEXT NOT NULL,
  snapshot_json TEXT NOT NULL
);
