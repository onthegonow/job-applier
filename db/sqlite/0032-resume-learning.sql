-- What the person decided about résumé suggestions, and the written rules drawn from it. All of it
-- stays in this database. Workflow steps carry only IDs and counts.
-- One generation run for one job. `resume` is the main résumé its copy comes from.
CREATE TABLE job_applier_learning_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  resume TEXT NOT NULL CHECK (resume IN ('us','eu','eu-enterprise')),
  title_group TEXT NOT NULL,
  -- Every fifth job is written without learned rules, for comparison.
  baseline INTEGER NOT NULL DEFAULT 0,
  -- IDs of the rules in force, in the order the prompt labels them R1, R2 and so on.
  rules_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rules_json)),
  learned_rules INTEGER NOT NULL DEFAULT 0,
  provider TEXT,
  model TEXT,
  -- Rebuilt from an old run instead of recorded as it happened.
  recovered INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL
);
CREATE INDEX job_applier_learning_runs_job ON job_applier_learning_runs(job_id,created_ms);
CREATE TABLE job_applier_learning_suggestions (
  suggestion_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES job_applier_learning_runs(run_id),
  field TEXT NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('headline','summary','bullet')),
  requirement_ids_json TEXT NOT NULL CHECK (json_valid(requirement_ids_json)),
  original_text TEXT,
  proposed_text TEXT NOT NULL,
  placeholder TEXT,
  example TEXT,
  reason TEXT NOT NULL,
  -- IDs of the rules the writer said shaped this suggestion.
  rules_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rules_json)),
  UNIQUE (run_id, field)
);
-- Append only. An undo is a new row, never a deletion.
CREATE TABLE job_applier_learning_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN
    ('accept','reject','undo','edit','unknown','superseded','completed','submitted')),
  suggestion_id TEXT,
  run_id TEXT,
  -- Empty when the person edited a main résumé.
  job_id TEXT,
  resume TEXT NOT NULL CHECK (resume IN ('us','eu','eu-enterprise')),
  field TEXT,
  section TEXT CHECK (section IN ('headline','summary','bullet')),
  -- How many suggestions the same click decided.
  batch INTEGER NOT NULL DEFAULT 1,
  opened INTEGER NOT NULL DEFAULT 0,
  reason TEXT CHECK (reason IN ('wording','untrue','irrelevant','length')),
  text_before TEXT,
  text_after TEXT,
  recovered INTEGER NOT NULL DEFAULT 0,
  at_ms INTEGER NOT NULL
);
CREATE INDEX job_applier_learning_events_job ON job_applier_learning_events(job_id,resume);
CREATE INDEX job_applier_learning_events_suggestion ON job_applier_learning_events(suggestion_id);
-- What became of each suggestion when the résumé step was ticked, and again at submission.
CREATE TABLE job_applier_learning_outcomes (
  suggestion_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('completed','submitted')),
  outcome TEXT NOT NULL CHECK (outcome IN ('kept','reworded','reverted','pending')),
  final_text TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  PRIMARY KEY (suggestion_id, stage)
);
-- A rule belongs to one main résumé. A pattern across résumés is an entry of its own.
CREATE TABLE job_applier_learning_rules (
  rule_id TEXT PRIMARY KEY NOT NULL,
  pattern INTEGER NOT NULL DEFAULT 0,
  resume TEXT CHECK (resume IN ('us','eu','eu-enterprise')),
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('keep','change','style')),
  section TEXT NOT NULL CHECK (section IN ('headline','summary','bullet','any')),
  title_group TEXT,
  status TEXT NOT NULL CHECK (status IN ('suggested','on','off')),
  origin TEXT NOT NULL CHECK (origin IN ('learned','starter','typed')),
  -- Set when decisions went against the rule and it was switched off to ask the person.
  contested INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL,
  switched_on_ms INTEGER,
  confirmed_ms INTEGER,
  CHECK ((pattern = 1) = (resume IS NULL))
);
CREATE TABLE job_applier_learning_support (
  rule_id TEXT NOT NULL,
  event_id INTEGER NOT NULL,
  PRIMARY KEY (rule_id, event_id)
);
-- The résumé rules behind a pattern.
CREATE TABLE job_applier_learning_pattern_rules (
  pattern_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  PRIMARY KEY (pattern_id, rule_id)
);
CREATE TABLE job_applier_learning_settings (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  enabled INTEGER NOT NULL
);
INSERT INTO job_applier_learning_settings (id, enabled) VALUES (1, 1);
-- Generic rules for everyone, one copy per main résumé, all switched off.
INSERT INTO job_applier_learning_rules
  (rule_id, resume, text, kind, section, status, origin, created_ms)
SELECT 'starter-' || r.value || '-' || s.key, r.value, json_extract(s.value, '$[2]'),
  json_extract(s.value, '$[0]'), json_extract(s.value, '$[1]'), 'suggested', 'starter', 0
FROM json_each('["us","eu","eu-enterprise"]') r, json_each('{
  "headline": ["keep","headline","Keep the opening words of the headline exactly as they are in this résumé and tailor only what follows them. Use a different opening only when a specific requirement clearly justifies it. Then explain in the reason why tailoring the rest is not enough, and cite that requirement."],
  "outcome": ["style","bullet","Open each bullet with the outcome, then say how it was reached."],
  "wording": ["keep","any","Keep the existing wording wherever it already answers the requirement."],
  "summary": ["change","summary","The summary may be reordered to lead with what this role needs most."]
}') s;
