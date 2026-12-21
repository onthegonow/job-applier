-- Latest completed résumé for each application and document. Keep even unmatched
-- criteria so an evidence gap remains distinguishable from an unseen requirement.
CREATE TABLE job_applier_resume_evidence (
  job_id TEXT NOT NULL REFERENCES job_applier_applications(job_id),
  document TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  requirement TEXT NOT NULL,
  posting_quote TEXT NOT NULL,
  importance TEXT NOT NULL,
  resume_version TEXT NOT NULL,
  application_version INTEGER NOT NULL,
  captured_at TEXT NOT NULL,
  passages_json TEXT NOT NULL CHECK (json_valid(passages_json)),
  PRIMARY KEY (job_id, document, requirement_id, posting_quote, importance)
);
CREATE INDEX job_applier_resume_by_requirement ON job_applier_resume_evidence(requirement_id);
-- Only verified passages may be suggested again. Keep changed text in the snapshot.
CREATE VIEW job_applier_resume_callouts AS
SELECT e.job_id, e.document, e.requirement_id, e.requirement, e.posting_quote,
  e.importance, e.resume_version, e.captured_at, json_extract(p.value, '$.quote') AS passage
FROM job_applier_resume_evidence e JOIN json_each(e.passages_json) p
WHERE json_extract(p.value, '$.current') = 1;
