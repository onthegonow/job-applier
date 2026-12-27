-- One prepared reply to an email that asks for an interview. The assistant proposes times and a
-- draft, the person approves or declines, and an approved draft is sent once. Pikku's run holds
-- the progress: this row holds the proposal, the person's decision and how the send ended.
-- `outcome` stays empty while the run works or waits. A send that was asked for and never
-- confirmed is uncertain, and only the person settles it.
CREATE TABLE job_applier_interview_replies (
  id TEXT PRIMARY KEY NOT NULL,
  mailbox TEXT NOT NULL,
  message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  run_id TEXT,
  times_json TEXT NOT NULL DEFAULT '[]',
  draft TEXT NOT NULL DEFAULT '',
  -- Grows with every saved edit. A yes names the revision it approved.
  revision INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL,
  proposed_ms INTEGER,
  decided_ms INTEGER,
  -- The revision the person approved. Empty after a decline.
  approved_revision INTEGER,
  -- Set just before the assistant is asked to send. From then on a send may have gone out.
  send_asked_ms INTEGER,
  outcome TEXT CHECK (outcome IN ('sent', 'uncertain', 'notSent', 'declined', 'unavailable', 'failed')),
  -- Who settled an uncertain send: the check of the sent mail, or the person.
  settled_by TEXT CHECK (settled_by IN ('check', 'person')),
  ended_ms INTEGER
);
CREATE UNIQUE INDEX job_applier_interview_reply_message ON job_applier_interview_replies(mailbox, message_id);
CREATE INDEX job_applier_interview_reply_open ON job_applier_interview_replies(outcome, run_id);
