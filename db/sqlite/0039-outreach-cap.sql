-- The person's daily limits on LinkedIn sends, changed in Settings.
ALTER TABLE job_applier_outreach_state ADD COLUMN invitation_cap INTEGER NOT NULL DEFAULT 20;
ALTER TABLE job_applier_outreach_state ADD COLUMN message_cap INTEGER NOT NULL DEFAULT 20;
-- When a message's text was released to be sent. A send whose outcome is unknown has no
-- sent_at, and still counts against the day it was tried.
ALTER TABLE job_applier_outreach_leads ADD COLUMN claimed_at INTEGER;
