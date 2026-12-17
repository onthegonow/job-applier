-- Track whole-catalog sync requests with a revision so an acknowledgement
-- cannot clear a save that took place while the connector was reading Sheets.
ALTER TABLE job_applier_catalog_sync ADD COLUMN queued_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE job_applier_catalog_sync ADD COLUMN completed_revision INTEGER NOT NULL DEFAULT 0;
