-- The résumé lines the person approved, and the requirements each one meets. A line can meet many
-- requirements and a requirement can have many lines. Only the text that stands in a job's résumé
-- now is here: a line that is reworded, undone or removed is replaced.
CREATE TABLE job_applier_approved_lines (
  job_id TEXT NOT NULL,
  -- The job's own copy.
  region TEXT NOT NULL CHECK (region IN ('us','eu')),
  field TEXT NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('headline','summary','bullet')),
  -- The heading a bullet stands under: its employer and role. Empty for a headline or a summary.
  place TEXT NOT NULL,
  text TEXT NOT NULL,
  -- When the person accepted, wrote or kept it.
  approved_ms INTEGER NOT NULL,
  PRIMARY KEY (job_id, region, field)
);
CREATE TABLE job_applier_approved_matches (
  job_id TEXT NOT NULL,
  region TEXT NOT NULL,
  field TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  requirement TEXT NOT NULL,
  importance TEXT NOT NULL CHECK (importance IN ('core','preferred')),
  -- `partial` also when no check has read the line as it is now.
  status TEXT NOT NULL CHECK (status IN ('covered','partial')),
  PRIMARY KEY (job_id, region, field, requirement_id),
  FOREIGN KEY (job_id, region, field) REFERENCES job_applier_approved_lines(job_id, region, field)
);
