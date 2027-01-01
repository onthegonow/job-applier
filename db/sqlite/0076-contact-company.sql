-- The company a person on the outreach page works at, apart from the employer of the job. Null until
-- it was read from their title, and '' when neither the title nor their profile names one. Rows
-- from before are null, so they are read once, one question for each application.
ALTER TABLE job_applier_outreach_leads ADD COLUMN company TEXT;
-- `part` only with a source: the company is part of the employer, or owned by it.
ALTER TABLE job_applier_outreach_leads ADD COLUMN company_relation TEXT
  CHECK (company_relation IN ('same','part','unknown'));
-- Where that is said: {"from":"posting","quote":"…"}.
ALTER TABLE job_applier_outreach_leads ADD COLUMN company_source TEXT;
-- Why the person changed the message, in their own words.
ALTER TABLE job_applier_outreach_leads ADD COLUMN change_reason TEXT;
-- The company the message went to, where `company` is the employer of the job. Null until it was
-- sorted for that, so every message from before is sorted once more. Its kinds stay as they are.
ALTER TABLE job_applier_approved_messages ADD COLUMN person_company TEXT;
ALTER TABLE job_applier_approved_messages ADD COLUMN change_reason TEXT;
-- When the message may be reused, which the sorting takes from the reason. Null until then, '' for
-- a reason that sets no condition.
ALTER TABLE job_applier_approved_messages ADD COLUMN reuse_condition TEXT;
