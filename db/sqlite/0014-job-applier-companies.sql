-- The original tracker row already contains one application state per job.
CREATE TABLE job_applier_companies (
  company_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  website TEXT,
  industry TEXT,
  product TEXT,
  financing TEXT,
  financing_url TEXT,
  employees TEXT,
  employees_url TEXT,
  researched_at TEXT,
  research_key TEXT,
  research_due INTEGER
);
CREATE TABLE job_applier_jobs (
  job_id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES job_applier_companies(company_id),
  title TEXT NOT NULL,
  listing_url TEXT NOT NULL,
  source TEXT NOT NULL,
  location TEXT NOT NULL,
  archive_path TEXT
);
CREATE INDEX job_applier_jobs_company ON job_applier_jobs(company_id);
ALTER TABLE job_applier_tracker RENAME TO job_applier_applications;
-- One projection per captured occurrence keeps catalog revisions authoritative.
CREATE VIEW job_applier_job_requirements AS
SELECT c.record_id AS requirement_id, json_extract(q.value,'$.jobId') AS job_id,
  json_extract(c.cells_json,'$[1]') AS requirement, json_extract(q.value,'$.quote') AS quote,
  json_extract(q.value,'$.sourceHash') AS source_hash, json_extract(q.value,'$.importance') AS importance,
  json_extract(q.value,'$.kind') AS kind
FROM job_applier_catalog_rows c
JOIN json_each(CASE WHEN c.tab='Job Requirements' THEN coalesce(nullif(json_extract(c.cells_json,'$[4]'),''),'[]') ELSE '[]' END) q;
CREATE VIEW job_applier_application_fields AS
SELECT c.record_id AS question_id, json_extract(f.value,'$.jobId') AS job_id,
  json_extract(f.value,'$.formId') AS form_id, json_extract(f.value,'$.position') AS position,
  coalesce(json_extract(f.value,'$.observedLabel'),json_extract(c.cells_json,'$[1]')) AS label,
  json_extract(c.cells_json,'$[2]') AS kind, json_extract(f.value,'$.required') AS required,
  json_extract(c.cells_json,'$[3]') AS options
FROM job_applier_catalog_rows c
JOIN json_each(CASE WHEN c.tab='Application Submission Questions' THEN coalesce(nullif(json_extract(c.cells_json,'$[13]'),''),'{}') ELSE '{}' END, '$.entries') f;
