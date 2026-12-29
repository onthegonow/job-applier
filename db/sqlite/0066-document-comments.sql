-- What was said and decided in the comments of a job's résumé and letter, one row for each. The
-- review markup keeps only what is open, and the next letter replaces it. Decisions on the
-- assistant's résumé suggestions are in job_applier_learning_events and are not repeated here.
CREATE TABLE job_applier_document_comments (
  -- Given by the editor, so a save that is sent twice adds nothing.
  entry_id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  document TEXT NOT NULL CHECK (document IN ('resume','letter')),
  region TEXT NOT NULL CHECK (region IN ('us','eu')),
  -- The generation whose markup it belongs to. A letter's markup is always `letter`.
  run_id TEXT NOT NULL,
  -- The comment, tracked change or résumé field it is about, or the run of a whole letter.
  thread TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('comment','accept','reject')),
  -- Who proposed what was decided, or who wrote the comment.
  author TEXT NOT NULL CHECK (author IN ('person','assistant')),
  quote TEXT,
  text_before TEXT,
  text_after TEXT,
  body TEXT,
  at_ms INTEGER NOT NULL
);
CREATE INDEX job_applier_document_comments_job ON job_applier_document_comments(job_id,document);
