-- One record per email and the decision about which application it belongs to. No body text.
CREATE TABLE job_applier_mail (
  mailbox TEXT NOT NULL,
  message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  job_id TEXT,
  candidates_json TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL,
  filed_by TEXT,
  moves_forward TEXT NOT NULL DEFAULT 'unclear',
  PRIMARY KEY (mailbox, message_id)
);
CREATE INDEX job_applier_mail_job ON job_applier_mail(job_id,sent_at);
CREATE INDEX job_applier_mail_state ON job_applier_mail(state,sent_at);
-- Rows already past Applied get a decision time, so later mail can move them and older mail cannot.
UPDATE job_applier_applications
SET data_json = json_set(data_json, '$.statusSetAt', CAST(strftime('%s','now') AS INTEGER) * 1000)
WHERE CASE WHEN json_valid(data_json) THEN
  json_extract(data_json, '$.status') IN ('Interview Requested','Interview Scheduled','Interview Complete','Offer','Negotiating','Interviewing','Rejected','Closed')
  AND json_type(data_json, '$.statusSetAt') IS NULL
ELSE 0 END;
-- Every status written before mail was stored is the baseline that mail is replayed over.
UPDATE job_applier_applications
SET data_json = json_set(data_json, '$.baseline', json_patch('{}', json_object(
  'status', json_extract(data_json, '$.status'),
  'at', json_extract(data_json, '$.statusSetAt'))))
WHERE CASE WHEN json_valid(data_json) THEN
  json_type(data_json, '$.status') = 'text' AND json_type(data_json, '$.baseline') IS NULL
ELSE 0 END;
