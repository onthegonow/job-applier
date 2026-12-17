-- Preserve all five source grids, including formula text and rendered dates.
CREATE TABLE job_applier_workbook (
  name TEXT PRIMARY KEY NOT NULL,
  grid_json TEXT NOT NULL,
  imported_at TEXT NOT NULL
);
-- One editable record per LinkedIn job. Imported cells are never re-applied over local edits.
CREATE TABLE job_applier_tracker (
  job_id TEXT PRIMARY KEY NOT NULL,
  data_json TEXT NOT NULL,
  version INTEGER NOT NULL
);
