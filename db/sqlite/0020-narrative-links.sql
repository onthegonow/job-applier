-- These tables can already contain the applicant's privately recorded notes.
CREATE TABLE IF NOT EXISTS job_applier_narratives (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS job_applier_narrative_links (
  job_id TEXT NOT NULL REFERENCES job_applier_applications(job_id),
  requirement_id TEXT NOT NULL,
  requirement TEXT NOT NULL,
  posting_quote TEXT NOT NULL,
  importance TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  narrative_id TEXT NOT NULL REFERENCES job_applier_narratives(id),
  kind TEXT NOT NULL,
  revision TEXT NOT NULL,
  PRIMARY KEY (job_id, requirement_id, narrative_id, kind, revision)
);
CREATE INDEX IF NOT EXISTS job_applier_narrative_matches
  ON job_applier_narrative_links(requirement_id);
