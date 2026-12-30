-- Clinics and other cold prospects of the Health track. None of them is a job: nothing here points at
-- a job, an application or a company, and nothing in the job search reads this table.
CREATE TABLE job_applier_health_prospects (
  -- The website's host, without www. It says which clinic this is.
  domain TEXT PRIMARY KEY NOT NULL,
  website TEXT NOT NULL,
  name TEXT NOT NULL,
  linkedin TEXT,
  -- One of `healthKinds` in `prospects.schemas.ts`. The list grows there, so it is not checked here.
  kind TEXT,
  city TEXT,
  address TEXT,
  business_email TEXT,
  sites TEXT,
  -- Null means that nobody looked.
  glp1_status TEXT CHECK (glp1_status IN ('yes','likely','none')),
  glp1_evidence TEXT,
  glp1_url TEXT,
  homeopathy_status TEXT NOT NULL DEFAULT 'unchecked'
    CHECK (homeopathy_status IN ('clear','hold','found','unchecked')),
  homeopathy_url TEXT,
  sign_text TEXT,
  sign_url TEXT,
  sign_date TEXT,
  -- [{"name":"","role":null,"linkedin":null,"source":null}], at most two.
  people_json TEXT NOT NULL DEFAULT '[]',
  -- [{"title":"","url":null,"posted":null}]
  jobs_json TEXT NOT NULL DEFAULT '[]',
  why TEXT,
  concerns TEXT,
  -- From here on it is the person's, and no search changes it.
  state TEXT NOT NULL DEFAULT 'found'
    CHECK (state IN ('found','kept','skipped','contacted','talking','closed')),
  do_not_contact INTEGER NOT NULL DEFAULT 0 CHECK (do_not_contact IN (0,1)),
  notes TEXT NOT NULL DEFAULT '',
  draft TEXT NOT NULL DEFAULT '',
  -- 1 once the person wrote or emptied the draft. A prepared one then never replaces it.
  draft_edited INTEGER NOT NULL DEFAULT 0 CHECK (draft_edited IN (0,1)),
  contacted_ms INTEGER,
  replied_ms INTEGER,
  -- When the facts were checked, as whoever checked them wrote it.
  checked_at TEXT,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
