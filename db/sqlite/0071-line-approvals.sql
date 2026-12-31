-- Every time the person approved a line: a use of it is never overwritten, limited or cleaned up.
-- What they exported as a PDF, which approves all of it. It is kept first, on its own, so that no
-- approval is lost when working out the lines fails. The app's own history has the text.
CREATE TABLE job_applier_document_exports (
  job_id TEXT NOT NULL,
  document TEXT NOT NULL CHECK (document IN ('resume','letter')),
  region TEXT NOT NULL CHECK (region IN ('us','eu')),
  -- The digest of the saved file that was exported.
  version TEXT NOT NULL,
  exported_ms INTEGER NOT NULL,
  PRIMARY KEY (job_id, document, region, version, exported_ms)
);
-- The lines get a number, so that a field can have had several approved wordings. Every row stays.
-- The old rows wait in temporary tables. Renaming a new table instead would leave the references to
-- it on its first name, wherever SQLite's legacy_alter_table is on, as it is on macOS.
CREATE TEMP TABLE approved_lines_before AS SELECT * FROM job_applier_approved_lines;
CREATE TEMP TABLE approved_matches_before AS SELECT * FROM job_applier_approved_matches;
DROP TABLE job_applier_approved_matches;
DROP TABLE job_applier_approved_lines;
CREATE TABLE job_applier_approved_lines (
  line_id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  -- The job's own copy, or the résumé that a letter goes with.
  region TEXT NOT NULL CHECK (region IN ('us','eu')),
  -- A field of the résumé. For a sentence of a letter, a key made from its text.
  field TEXT NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('headline','summary','bullet','sentence','message')),
  -- The heading a bullet stands under: its employer and role. Empty for anything else.
  place TEXT NOT NULL,
  text TEXT NOT NULL,
  -- The earlier approved wording that this one is a small change of.
  adapted_from TEXT,
  UNIQUE (job_id, region, field, text)
);
CREATE TABLE job_applier_approved_matches (
  line_id INTEGER NOT NULL REFERENCES job_applier_approved_lines(line_id),
  requirement_id TEXT NOT NULL,
  requirement TEXT NOT NULL,
  importance TEXT NOT NULL CHECK (importance IN ('core','preferred')),
  -- `partial` also when no check has read the line as it is now.
  status TEXT NOT NULL CHECK (status IN ('covered','partial')),
  PRIMARY KEY (line_id, requirement_id)
);
CREATE TABLE job_applier_line_approvals (
  approval_id INTEGER PRIMARY KEY AUTOINCREMENT,
  line_id INTEGER NOT NULL REFERENCES job_applier_approved_lines(line_id),
  -- `earlier` is from before the app kept how.
  how TEXT NOT NULL CHECK (how IN ('accepted','written','completed','exported','submitted','sent','earlier')),
  -- 0 when the time is not known.
  at_ms INTEGER NOT NULL,
  -- The digest of the saved file it stood in. Empty for a submission, which has its own copy, and
  -- where it is not known.
  version TEXT,
  -- A step that runs again finds the approval it recorded.
  UNIQUE (line_id, how, at_ms)
);
INSERT INTO job_applier_approved_lines (job_id, region, field, section, place, text)
  SELECT job_id, region, field, section, place, text FROM approved_lines_before;
INSERT INTO job_applier_approved_matches
    (line_id, requirement_id, requirement, importance, status)
  SELECT l.line_id, m.requirement_id, m.requirement, m.importance, m.status
  FROM approved_matches_before m
  JOIN job_applier_approved_lines l USING (job_id, region, field);
INSERT INTO job_applier_line_approvals (line_id, how, at_ms)
  SELECT l.line_id, 'earlier', o.approved_ms
  FROM approved_lines_before o
  JOIN job_applier_approved_lines l USING (job_id, region, field);
DROP TABLE approved_matches_before;
DROP TABLE approved_lines_before;
CREATE INDEX job_applier_approved_lines_text ON job_applier_approved_lines (text);
-- The approved line that a résumé suggestion adapts.
ALTER TABLE job_applier_learning_suggestions ADD COLUMN adapted_from TEXT;
-- The letter that was last generated for a job and put in the editor. The saved letter, its PDF and
-- an application prepared with it change only when the text does, so this stays beside them.
CREATE TABLE job_applier_generated_letters (
  job_id TEXT PRIMARY KEY,
  -- The generation. The markup of its suggestions is kept under this ID.
  run_id TEXT NOT NULL,
  letter_json TEXT NOT NULL,
  -- 1 while the person still has to decide on some of its changes to the text that was there.
  open INTEGER NOT NULL CHECK (open IN (0,1))
);
