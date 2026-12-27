-- What a new person sets up: their own main résumé, their own job search, and that setup is done.
-- Each table holds one row. A step is done when its row exists, so setup resumes where it stopped.
CREATE TABLE job_applier_main_resume (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- The copy in Pikku's content storage. The person's own file is only read.
  file_key TEXT NOT NULL,
  name TEXT NOT NULL,
  saved_ms INTEGER NOT NULL
);
CREATE TABLE job_applier_job_search (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  roles_json TEXT NOT NULL,
  locations_json TEXT NOT NULL,
  -- Any of onsite, hybrid and remote. Empty means all of them.
  workplaces_json TEXT NOT NULL,
  -- Searches the person worded themselves. They replace the ones made from the roles.
  queries_json TEXT NOT NULL,
  saved_ms INTEGER NOT NULL
);
CREATE TABLE job_applier_onboarding (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  completed_ms INTEGER NOT NULL
);
-- A copy that already tracks jobs is set up and is never asked. Until now the app looked for
-- these three words in a title, so they become its saved role types and its estimates stay.
INSERT INTO job_applier_onboarding (id, completed_ms)
SELECT 1, unixepoch() * 1000 WHERE EXISTS (SELECT 1 FROM job_applier_jobs);
INSERT INTO job_applier_job_search
  (id, roles_json, locations_json, workplaces_json, queries_json, saved_ms)
SELECT 1, '["Product","Produit","Produkt"]', '[]', '[]', '[]', unixepoch() * 1000
WHERE EXISTS (SELECT 1 FROM job_applier_jobs);
