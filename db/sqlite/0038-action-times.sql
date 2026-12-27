-- When each thing that waited for the person was first seen and when it left the list. One row for
-- each time it was open. The list itself is computed, so these rows never decide what is open.
-- No private text: the key is a kind and a hash.
CREATE TABLE job_applier_action_times (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  job_id TEXT,
  first_seen_ms INTEGER NOT NULL,
  acted_ms INTEGER
);
CREATE UNIQUE INDEX job_applier_action_open ON job_applier_action_times(item_key) WHERE acted_ms IS NULL;
CREATE INDEX job_applier_action_kind ON job_applier_action_times(kind, first_seen_ms);
