-- LinkedIn's own number and full name for a place the person searches in. Its result page ignores a
-- place that is only named, so each place is looked up once and remembered here.
CREATE TABLE job_applier_linkedin_places (
  -- The place as the person wrote it, in lower case.
  place TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  geo_id TEXT NOT NULL,
  saved_ms INTEGER NOT NULL
);
