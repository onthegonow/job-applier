-- Bug reports the person sent from the app. Each has its own ID, which the update server uses to
-- keep a report that arrives twice only once. It replaces a list of reported faults.
CREATE TABLE job_applier_bug_reports_new (
  report_id TEXT PRIMARY KEY NOT NULL,
  -- The version, workflow, step and code of the fault, when the report is about one.
  report_key TEXT,
  -- The exact text to send. Removed once the server has it.
  body TEXT,
  created_ms INTEGER NOT NULL,
  -- Null until the update server has confirmed it.
  sent_ms INTEGER
);
INSERT INTO job_applier_bug_reports_new (report_id, report_key, body, created_ms, sent_ms)
  SELECT 'before-0049:' || report_key, report_key, NULL, sent_ms, sent_ms FROM job_applier_bug_reports;
DROP TABLE job_applier_bug_reports;
ALTER TABLE job_applier_bug_reports_new RENAME TO job_applier_bug_reports;
CREATE INDEX job_applier_bug_reports_key ON job_applier_bug_reports (report_key);
