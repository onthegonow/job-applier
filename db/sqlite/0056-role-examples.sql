-- One run of Role examples: people on LinkedIn who hold a role, read for the person to vote on.
-- Everything here is other people's data. It stays on this Mac and goes when the study is deleted.
CREATE TABLE job_applier_peer_studies (
  id TEXT PRIMARY KEY NOT NULL,
  role TEXT NOT NULL,
  industries_json TEXT NOT NULL,
  -- Company size. The largest only, for now.
  size TEXT NOT NULL CHECK (size IN ('largest')),
  -- Where the person started it from.
  origin TEXT NOT NULL CHECK (origin IN ('tracker','page','onboarding','role','assistant')),
  state TEXT NOT NULL CHECK (state IN ('finding','reading','ready','needs_person','failed')),
  -- A short code for why it needs the person or failed.
  problem TEXT,
  -- The workflow run that finds and reads the people.
  run_id TEXT,
  -- The person's own LinkedIn profile, read once to compare.
  own_profile_json TEXT,
  learn_state TEXT NOT NULL DEFAULT 'none' CHECK (learn_state IN ('none','running','done','failed')),
  learn_run_id TEXT,
  -- Résumé preferences that the rule check turned away. Only their number is kept.
  refused_rules INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
-- One unfinished study for each role, however it is typed. `lower` folds only ASCII letters.
CREATE UNIQUE INDEX job_applier_peer_studies_unfinished ON job_applier_peer_studies(lower(trim(role)))
  WHERE state IN ('finding','reading');
-- The people of a study. Finding and reading fill in the profile, and only the person votes.
CREATE TABLE job_applier_peer_profiles (
  study_id TEXT NOT NULL REFERENCES job_applier_peer_studies(id) ON DELETE CASCADE,
  -- Always https://www.linkedin.com/in/<slug>/, so a person is in a study once.
  url TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  headline TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  company_size TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT '',
  experience_json TEXT NOT NULL DEFAULT '[]',
  skills_json TEXT NOT NULL DEFAULT '[]',
  education_json TEXT NOT NULL DEFAULT '[]',
  -- The parts of the profile that could not be read.
  unreadable_json TEXT NOT NULL DEFAULT '[]',
  read_state TEXT NOT NULL DEFAULT 'found' CHECK (read_state IN ('found','read','unreadable')),
  -- 1 is a good example, -1 leaves it out, 0 is no vote yet.
  vote INTEGER NOT NULL DEFAULT 0 CHECK (vote IN (-1,0,1)),
  note TEXT NOT NULL DEFAULT '',
  -- The order they were found in.
  position INTEGER NOT NULL,
  read_ms INTEGER,
  PRIMARY KEY (study_id, url)
);
-- What the voted-up examples suggest to change. Nothing here is applied by the app.
CREATE TABLE job_applier_peer_suggestions (
  id TEXT PRIMARY KEY NOT NULL,
  study_id TEXT NOT NULL REFERENCES job_applier_peer_studies(id) ON DELETE CASCADE,
  target TEXT NOT NULL CHECK (target IN ('linkedin','resume')),
  -- LinkedIn: headline, about, experience or skills. Résumé: a section of the learned rules.
  section TEXT NOT NULL,
  text TEXT NOT NULL,
  -- Proposed words from the person's own facts, for LinkedIn only.
  wording TEXT,
  -- How many of the voted-up examples show it.
  support INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'suggested' CHECK (state IN ('suggested','done','dismissed')),
  -- The learned rule made from a résumé suggestion. It outlives the study.
  rule_id TEXT,
  created_ms INTEGER NOT NULL
);
CREATE INDEX job_applier_peer_suggestions_study ON job_applier_peer_suggestions(study_id);
