-- One interview, the transcript revisions it came from and the checked items read out of it.
CREATE TABLE job_applier_interviews (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT REFERENCES job_applier_applications(job_id),
  round TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  mapped_by TEXT,
  extraction_state TEXT NOT NULL DEFAULT 'none',
  extraction_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX job_applier_interviews_job ON job_applier_interviews(job_id);
CREATE TABLE job_applier_transcripts (
  interview_id TEXT NOT NULL REFERENCES job_applier_interviews(id),
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  data_json TEXT NOT NULL,
  file_key TEXT,
  UNIQUE (source, external_id, revision)
);
CREATE INDEX job_applier_transcripts_interview ON job_applier_transcripts(interview_id);
CREATE TABLE job_applier_interview_items (
  interview_id TEXT NOT NULL REFERENCES job_applier_interviews(id),
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  type TEXT NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (interview_id, id)
);
