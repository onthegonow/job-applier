-- What the assistant thinks of each example. The person's vote and note stay their own and win.
ALTER TABLE job_applier_peer_profiles ADD COLUMN agent_pick INTEGER CHECK (agent_pick IN (-1,1));
ALTER TABLE job_applier_peer_profiles ADD COLUMN agent_comment TEXT NOT NULL DEFAULT '';
-- The run that comments on the examples, and a short code for why it stopped.
ALTER TABLE job_applier_peer_studies ADD COLUMN comment_state TEXT NOT NULL DEFAULT 'none'
  CHECK (comment_state IN ('none','running','done','failed'));
ALTER TABLE job_applier_peer_studies ADD COLUMN comment_problem TEXT;
ALTER TABLE job_applier_peer_studies ADD COLUMN comment_run_id TEXT;
-- A mark of the picks and notes that the suggestions come from. Other picks have another mark.
ALTER TABLE job_applier_peer_studies ADD COLUMN learned_mark TEXT;
-- When the person last changed a vote or a note. A comparison waits until they have stopped.
ALTER TABLE job_applier_peer_studies ADD COLUMN voted_ms INTEGER;
-- Where a suggestion comes from: the person's résumé, the examples, both of these, their saved job
-- search, or their LinkedIn profile itself.
ALTER TABLE job_applier_peer_suggestions ADD COLUMN source TEXT NOT NULL DEFAULT 'research'
  CHECK (source IN ('resume','research','both','search','profile'));
-- What the person's LinkedIn profile says there now, in its own words.
ALTER TABLE job_applier_peer_suggestions ADD COLUMN current_text TEXT;
-- The answers to choose from, and the place of the recommended one in that list.
ALTER TABLE job_applier_peer_suggestions ADD COLUMN options_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE job_applier_peer_suggestions ADD COLUMN recommended INTEGER;
-- The person's answer: the place of an option, or -1 for their own words, which are kept beside it.
ALTER TABLE job_applier_peer_suggestions ADD COLUMN choice INTEGER;
ALTER TABLE job_applier_peer_suggestions ADD COLUMN own_text TEXT NOT NULL DEFAULT '';
-- 1 when the main chat put it there. A comparison leaves such a suggestion alone.
ALTER TABLE job_applier_peer_suggestions ADD COLUMN placed INTEGER NOT NULL DEFAULT 0 CHECK (placed IN (0,1));
-- Suggestions from before had one wording at most. It becomes their one option.
UPDATE job_applier_peer_suggestions SET source = 'resume' WHERE support = 0;
UPDATE job_applier_peer_suggestions
  SET options_json = json_array(json_object('kind', 'wording', 'text', wording)), recommended = 0
  WHERE target = 'linkedin' AND trim(coalesce(wording, '')) <> '';
-- One that the person did not want is one that they chose to leave as it is.
UPDATE job_applier_peer_suggestions
  SET options_json = json_insert(options_json, '$[#]', json_object('kind', 'keep', 'text', '')),
    choice = json_array_length(options_json),
    state = 'suggested'
  WHERE target = 'linkedin' AND state = 'dismissed';
