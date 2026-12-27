-- The person's résumés as a tree of forks. A row says what was forked from what, where the app keeps
-- the editable text, and where that résumé's PDFs go in the person's own folders.
CREATE TABLE job_applier_resumes (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  -- Any word. The app knows main, role and opportunity.
  label TEXT NOT NULL,
  parent_id TEXT REFERENCES job_applier_resumes (id),
  job_id TEXT,
  -- Which of the editor's two sides it opens on.
  region TEXT NOT NULL CHECK (region IN ('us', 'eu')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  -- The place and the kind of role it is for, in the person's words.
  location TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  headline TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  -- 1 while its text had unresolved [[prompts]] when it was last looked at.
  placeholder INTEGER NOT NULL DEFAULT 0 CHECK (placeholder IN (0, 1)),
  -- Where the editable text is: a file in Pikku's content storage, or the folder in which the
  -- editor keeps it, from the app's own root. Both are null when only a PDF is left.
  file_key TEXT,
  folder TEXT UNIQUE,
  -- Where its résumé and cover letter are exported as PDF. The files may not be there.
  export_folder TEXT NOT NULL UNIQUE,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  CHECK (label <> 'main' OR parent_id IS NULL),
  CHECK (is_default = 0 OR label = 'main'),
  CHECK (parent_id <> id),
  CHECK (file_key IS NULL OR folder IS NULL)
);
CREATE UNIQUE INDEX job_applier_resumes_default ON job_applier_resumes (is_default) WHERE is_default = 1;
CREATE INDEX job_applier_resumes_parent ON job_applier_resumes (parent_id);
CREATE INDEX job_applier_resumes_job ON job_applier_resumes (job_id);
-- Every fork, import and merge, once each.
CREATE TABLE job_applier_resume_events (
  event_key TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fork', 'import', 'merge')),
  resume_id TEXT NOT NULL,
  -- What it was forked from, or merged into.
  other_id TEXT,
  -- The text a merge changed: field, before and after.
  changes_json TEXT,
  at_ms INTEGER NOT NULL
);
CREATE INDEX job_applier_resume_events_resume ON job_applier_resume_events (resume_id, at_ms);
-- Where exported PDFs go, when the person chose another place than Documents.
CREATE TABLE job_applier_resume_folder (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  path TEXT NOT NULL
);
