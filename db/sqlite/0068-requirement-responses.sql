-- Sentences of approved cover letters stand beside the résumé lines. SQLite cannot change a CHECK, so
-- both tables are copied and take the place of the old ones. Every row stays.
CREATE TABLE job_applier_approved_lines_next (
  job_id TEXT NOT NULL,
  -- The job's own copy, or the résumé that a letter goes with.
  region TEXT NOT NULL CHECK (region IN ('us','eu')),
  -- A field of the résumé. For a sentence of a letter, a key made from its text.
  field TEXT NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('headline','summary','bullet','sentence')),
  -- The heading a bullet stands under: its employer and role. Empty for anything else.
  place TEXT NOT NULL,
  text TEXT NOT NULL,
  -- When the person accepted, wrote or kept it.
  approved_ms INTEGER NOT NULL,
  PRIMARY KEY (job_id, region, field)
);
CREATE TABLE job_applier_approved_matches_next (
  job_id TEXT NOT NULL,
  region TEXT NOT NULL,
  field TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  requirement TEXT NOT NULL,
  importance TEXT NOT NULL CHECK (importance IN ('core','preferred')),
  -- `partial` also when no check has read the line as it is now.
  status TEXT NOT NULL CHECK (status IN ('covered','partial')),
  PRIMARY KEY (job_id, region, field, requirement_id),
  FOREIGN KEY (job_id, region, field)
    REFERENCES job_applier_approved_lines_next(job_id, region, field)
);
INSERT INTO job_applier_approved_lines_next
    (job_id, region, field, section, place, text, approved_ms)
  SELECT job_id, region, field, section, place, text, approved_ms
  FROM job_applier_approved_lines;
INSERT INTO job_applier_approved_matches_next
    (job_id, region, field, requirement_id, requirement, importance, status)
  SELECT job_id, region, field, requirement_id, requirement, importance, status
  FROM job_applier_approved_matches;
DROP TABLE job_applier_approved_matches;
DROP TABLE job_applier_approved_lines;
-- The reference between the two follows the new name.
ALTER TABLE job_applier_approved_lines_next RENAME TO job_applier_approved_lines;
ALTER TABLE job_applier_approved_matches_next RENAME TO job_applier_approved_matches;
-- What the person said does not show a requirement: this wording, wherever it stands. The matches are
-- made again from the checks, so this is kept apart from them.
CREATE TABLE job_applier_removed_matches (
  text TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  removed_ms INTEGER NOT NULL,
  PRIMARY KEY (text, requirement_id)
);
-- Approved sentences that the person took out of a letter or reworded, and when.
CREATE TABLE job_applier_letter_wording_gone (
  text TEXT PRIMARY KEY NOT NULL,
  gone_ms INTEGER NOT NULL
);
