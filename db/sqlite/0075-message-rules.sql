-- A rule may also be about the messages to one kind of person. SQLite cannot change a check, so the
-- two tables are built anew, with every row. Nothing refers to them with a foreign key, and they
-- have no index of their own.
CREATE TABLE job_applier_learning_rules_new (
  rule_id TEXT PRIMARY KEY NOT NULL,
  pattern INTEGER NOT NULL DEFAULT 0,
  resume TEXT CHECK (resume IN ('us','eu','eu-enterprise')),
  -- The kind of person, as in job_applier_approved_messages.
  person_group TEXT,
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('keep','change','style')),
  section TEXT NOT NULL CHECK (section IN ('headline','summary','bullet','any')),
  title_group TEXT,
  status TEXT NOT NULL CHECK (status IN ('suggested','on','off')),
  origin TEXT NOT NULL CHECK (origin IN ('learned','starter','typed','peers')),
  -- Set when decisions went against the rule and it was switched off to ask the person.
  contested INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL,
  switched_on_ms INTEGER,
  confirmed_ms INTEGER,
  -- One main résumé, every résumé, or the messages to one kind of person.
  CHECK ((resume IS NOT NULL) + (person_group IS NOT NULL) + (pattern = 1) = 1)
);
INSERT INTO job_applier_learning_rules_new
  (rule_id, pattern, resume, text, kind, section, title_group, status, origin, contested, created_ms, switched_on_ms, confirmed_ms)
  SELECT rule_id, pattern, resume, text, kind, section, title_group, status, origin, contested, created_ms, switched_on_ms, confirmed_ms
  FROM job_applier_learning_rules;
DROP TABLE job_applier_learning_rules;
ALTER TABLE job_applier_learning_rules_new RENAME TO job_applier_learning_rules;
-- A rule rests on decisions about a résumé or on approved messages.
CREATE TABLE job_applier_learning_support_new (
  rule_id TEXT NOT NULL,
  event_id INTEGER,
  -- The message, as in job_applier_approved_messages.
  line_id INTEGER,
  UNIQUE (rule_id, event_id),
  UNIQUE (rule_id, line_id),
  CHECK ((event_id IS NULL) <> (line_id IS NULL))
);
INSERT INTO job_applier_learning_support_new (rule_id, event_id)
  SELECT rule_id, event_id FROM job_applier_learning_support;
DROP TABLE job_applier_learning_support;
ALTER TABLE job_applier_learning_support_new RENAME TO job_applier_learning_support;
