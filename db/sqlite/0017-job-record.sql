ALTER TABLE job_applier_jobs ADD COLUMN score REAL;
ALTER TABLE job_applier_jobs ADD COLUMN region TEXT NOT NULL DEFAULT '';
ALTER TABLE job_applier_jobs ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE job_applier_jobs ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE job_applier_jobs ADD COLUMN capture_hash TEXT NOT NULL DEFAULT '';
