-- What else describes the wanted job: words that count for a posting, and titles to leave out.
ALTER TABLE job_applier_job_search ADD COLUMN keywords_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE job_applier_job_search ADD COLUMN exclude_json TEXT NOT NULL DEFAULT '[]';
-- What an assistant proposed to search for, with its reasons. One row, and nothing uses it until
-- the person confirms a job search.
CREATE TABLE job_applier_search_ideas (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- The résumé it was read from. Ideas from a replaced résumé are not shown.
  file_key TEXT NOT NULL,
  data_json TEXT NOT NULL
);
