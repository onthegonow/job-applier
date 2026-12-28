-- Whether a profile has a Featured section, and how many recommendations it shows. A fact that
-- was not seen is null or left out.
ALTER TABLE job_applier_peer_profiles ADD COLUMN extras_json TEXT NOT NULL DEFAULT '{}';
