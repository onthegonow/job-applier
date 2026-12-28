-- A rule may also come from Role examples. SQLite cannot change a check, so the table is built anew.
-- Nothing refers to it with a foreign key, and it has no index of its own.
CREATE TABLE job_applier_learning_rules_new (
  rule_id TEXT PRIMARY KEY NOT NULL,
  pattern INTEGER NOT NULL DEFAULT 0,
  resume TEXT CHECK (resume IN ('us','eu','eu-enterprise')),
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
  CHECK ((pattern = 1) = (resume IS NULL))
);
INSERT INTO job_applier_learning_rules_new
  (rule_id, pattern, resume, text, kind, section, title_group, status, origin, contested, created_ms, switched_on_ms, confirmed_ms)
  SELECT rule_id, pattern, resume, text, kind, section, title_group, status, origin, contested, created_ms, switched_on_ms, confirmed_ms
  FROM job_applier_learning_rules;
DROP TABLE job_applier_learning_rules;
ALTER TABLE job_applier_learning_rules_new RENAME TO job_applier_learning_rules;
