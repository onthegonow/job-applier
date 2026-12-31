-- The first messages the person approved or sent on LinkedIn. Each is a row of
-- job_applier_approved_lines with the section `message`: its field is the profile it went to, its
-- place that person's title, and its job is '' for a note that belongs to no job in the app. This
-- holds what only a message has. One person and one text are one message, whatever the job.
CREATE TABLE job_applier_approved_messages (
  line_id INTEGER PRIMARY KEY REFERENCES job_applier_approved_lines(line_id),
  -- As they were when it was approved, so that the next person gets their own in their place.
  person_name TEXT NOT NULL,
  company TEXT NOT NULL,
  job_title TEXT NOT NULL,
  -- The kind of person and the kind of role, which the assistant sorts it into. Null until then.
  person_group TEXT,
  job_role TEXT,
  -- The sentences that are true of this one person only, as they stand in the text.
  specific_json TEXT,
  -- What the assistant had drafted, when the app knows it.
  draft TEXT,
  -- For a note that was sent outside the app. Otherwise the lead says what became of it.
  outcome TEXT CHECK (outcome IN ('pending','accepted','replied'))
);
-- What LinkedIn shows about a person's work, for the one who writes the draft.
ALTER TABLE job_applier_outreach_leads ADD COLUMN about TEXT;
-- The assistant's draft as it was, and the approved message it was made from.
ALTER TABLE job_applier_outreach_leads ADD COLUMN draft TEXT;
ALTER TABLE job_applier_outreach_leads ADD COLUMN draft_from INTEGER;
