-- 1 when the app itself found the agent's quote in the message. It is 0 when the agent read
-- the mailbox, because the app never had the text to check.
ALTER TABLE job_applier_mail ADD COLUMN quote_checked INTEGER NOT NULL DEFAULT 0;
