-- A clinic goes through the same statuses as a job, `Status` in `application-status.ts`. The list
-- lives there, so it is not checked here.
ALTER TABLE job_applier_health_prospects ADD COLUMN status TEXT NOT NULL DEFAULT 'New';
UPDATE job_applier_health_prospects SET status = CASE state
  WHEN 'found' THEN 'New'
  WHEN 'kept' THEN 'In review'
  WHEN 'contacted' THEN 'Applied'
  WHEN 'talking' THEN 'Interview Requested'
  ELSE 'Closed' -- skipped and closed
END;
ALTER TABLE job_applier_health_prospects DROP COLUMN state;
-- Set when somebody first asks for the company's info. A company without a job is no employer.
ALTER TABLE job_applier_health_prospects
  ADD COLUMN company_id TEXT REFERENCES job_applier_companies(company_id);
