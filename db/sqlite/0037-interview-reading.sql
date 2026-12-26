-- How many items were left out of a reading because their quotes are not in the transcript.
ALTER TABLE job_applier_interviews ADD COLUMN left_out INTEGER NOT NULL DEFAULT 0;
