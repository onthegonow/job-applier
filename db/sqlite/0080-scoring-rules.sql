-- A rule may also be about one factor of the scores: a sentence learned from the jobs the person
-- starred. SQLite cannot change a check, so the two tables are built anew, with every row, as in
-- 0075. Nothing refers to them with a foreign key, and they have no index of their own.
CREATE TABLE job_applier_learning_rules_new (
  rule_id TEXT PRIMARY KEY NOT NULL,
  pattern INTEGER NOT NULL DEFAULT 0,
  resume TEXT CHECK (resume IN ('us','eu','eu-enterprise')),
  person_group TEXT,
  factor TEXT CHECK (factor IN ('location','role','experienceFit','salary','industry','stayingPower')),
  -- The track that a rule about a factor is kept for. Null is every track.
  track_id TEXT,
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('keep','change','style')),
  section TEXT NOT NULL CHECK (section IN ('headline','summary','bullet','any')),
  title_group TEXT,
  status TEXT NOT NULL CHECK (status IN ('suggested','on','off')),
  -- `choice`: from a job the person starred or found not a fit.
  origin TEXT NOT NULL CHECK (origin IN ('learned','starter','typed','peers','choice')),
  contested INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL,
  switched_on_ms INTEGER,
  confirmed_ms INTEGER,
  -- One main résumé, every résumé, the messages to one kind of person, or one factor.
  CHECK ((resume IS NOT NULL) + (person_group IS NOT NULL) + (factor IS NOT NULL) + (pattern = 1) = 1),
  CHECK (track_id IS NULL OR factor IS NOT NULL)
);
INSERT INTO job_applier_learning_rules_new
  (rule_id, pattern, resume, person_group, text, kind, section, title_group, status, origin, contested, created_ms, switched_on_ms, confirmed_ms)
  SELECT rule_id, pattern, resume, person_group, text, kind, section, title_group, status, origin, contested, created_ms, switched_on_ms, confirmed_ms
  FROM job_applier_learning_rules;
DROP TABLE job_applier_learning_rules;
ALTER TABLE job_applier_learning_rules_new RENAME TO job_applier_learning_rules;
-- A rule rests on decisions about a résumé, on approved messages or on choices of jobs.
CREATE TABLE job_applier_learning_support_new (
  rule_id TEXT NOT NULL,
  event_id INTEGER,
  line_id INTEGER,
  -- The choice, as in job_applier_job_choices.
  choice_id INTEGER,
  UNIQUE (rule_id, event_id),
  UNIQUE (rule_id, line_id),
  UNIQUE (rule_id, choice_id),
  CHECK ((event_id IS NOT NULL) + (line_id IS NOT NULL) + (choice_id IS NOT NULL) = 1)
);
INSERT INTO job_applier_learning_support_new (rule_id, event_id, line_id)
  SELECT rule_id, event_id, line_id FROM job_applier_learning_support;
DROP TABLE job_applier_learning_support;
ALTER TABLE job_applier_learning_support_new RENAME TO job_applier_learning_support;
