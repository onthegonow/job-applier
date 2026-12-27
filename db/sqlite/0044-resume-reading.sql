-- How far the app is with turning the saved main résumé into its editable form. One row, for the
-- résumé saved now. The run has the progress. A copy with its own templates never gets a row.
CREATE TABLE job_applier_resume_reading (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- Rises when the résumé is replaced or read again, so late work on an earlier one is dropped.
  revision INTEGER NOT NULL,
  -- What the person said was wrong with the reading before this one.
  note TEXT NOT NULL,
  -- The reading, with what its check found. Null until the assistant's answer is saved.
  data_json TEXT,
  -- When the person said yes and it became the main résumé in the editor.
  approved_ms INTEGER
);
