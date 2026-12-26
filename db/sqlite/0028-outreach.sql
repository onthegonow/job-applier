-- LinkedIn outreach. Workflow progress belongs to Pikku, so only the facts it acts on are here.
CREATE TABLE job_applier_outreach_boards (
  job_id TEXT PRIMARY KEY NOT NULL,
  account TEXT,
  checked_at INTEGER,
  attempted_at INTEGER,
  search TEXT CHECK (search IN ('find','monitor')),
  search_run TEXT,
  error TEXT
);
-- A lead holds its person while a message is approved, under way or delivered. The unique
-- column keeps two boards from messaging one person, whatever the code above it does.
CREATE TABLE job_applier_outreach_leads (
  job_id TEXT NOT NULL REFERENCES job_applier_outreach_boards(job_id),
  profile TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  mutuals INTEGER,
  mutual_profiles_json TEXT,
  connection TEXT NOT NULL CHECK (connection IN ('connected','none','pending')),
  state TEXT NOT NULL
    CHECK (state IN ('draft','queued','sending','sent','replied','uncertain','blocked')),
  revision TEXT NOT NULL,
  text TEXT NOT NULL,
  reply TEXT,
  reply_detected_at INTEGER,
  photo TEXT,
  context TEXT,
  sent_at INTEGER,
  sent_at_approximate INTEGER,
  thread TEXT,
  invite INTEGER,
  verified_revision TEXT,
  approved_at INTEGER,
  run_id TEXT,
  reserved_profile TEXT UNIQUE,
  PRIMARY KEY (job_id, profile),
  CHECK (state NOT IN ('queued','sending') OR reserved_profile IS profile)
);
CREATE INDEX job_applier_outreach_leads_profile ON job_applier_outreach_leads(profile);
CREATE INDEX job_applier_outreach_leads_state ON job_applier_outreach_leads(state);
-- One row, written in the same transaction as the import of the old queue file.
-- browser_run names the workflow run that is using the one LinkedIn browser session.
CREATE TABLE job_applier_outreach_state (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  imported_at INTEGER NOT NULL,
  browser_run TEXT
);
