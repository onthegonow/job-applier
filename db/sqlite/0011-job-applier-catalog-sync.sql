-- Local catalogs and their last verified Google Sheets state.
CREATE TABLE job_applier_catalog_rows (
  tab TEXT NOT NULL,
  record_id TEXT NOT NULL,
  local_row INTEGER NOT NULL CHECK (local_row >= 2),
  cells_json TEXT NOT NULL,
  baseline_json TEXT,
  conflict_json TEXT,
  PRIMARY KEY (tab, record_id),
  UNIQUE (tab, local_row)
);

CREATE TABLE job_applier_catalog_sync (
  id TEXT PRIMARY KEY NOT NULL,
  lease_id TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT,
  last_error TEXT
);
