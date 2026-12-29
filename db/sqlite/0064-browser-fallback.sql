-- LinkedIn work moves to the person's own browser while Job Applier's is signed out or cannot start.
-- A check that LinkedIn asks for is a state of its own, because nothing may go around one.
CREATE TABLE job_applier_background_browser_next (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- 1 for Job Applier's own background browser, 0 for the person's browser.
  in_use INTEGER NOT NULL CHECK (in_use IN (0,1)),
  -- What the background browser last showed. Null until it was seen.
  linkedin TEXT CHECK (linkedin IN ('signed_in','signed_out','check')),
  checked_ms INTEGER,
  -- When this sign-in was found to be over. The person is told once for each.
  expired_ms INTEGER,
  -- When the background browser did not start. Null once it does.
  start_failed_ms INTEGER,
  -- What stopped work in the person's own browser, and since when. Null when nothing is known.
  person_problem TEXT CHECK (person_problem IN ('signed_out','not_connected')),
  person_ms INTEGER
);
INSERT INTO job_applier_background_browser_next (id, in_use, linkedin, checked_ms, expired_ms)
  SELECT id, in_use, linkedin, checked_ms, CASE linkedin WHEN 'signed_out' THEN checked_ms END
  FROM job_applier_background_browser;
DROP TABLE job_applier_background_browser;
ALTER TABLE job_applier_background_browser_next RENAME TO job_applier_background_browser;
-- Which browser a task was given to.
ALTER TABLE job_applier_assistant_tasks ADD COLUMN browser TEXT CHECK (browser IN ('background','person'));
-- 1 once a worker did more than open and read pages. Such a task never moves to another browser.
ALTER TABLE job_applier_assistant_tasks ADD COLUMN begun INTEGER NOT NULL DEFAULT 0 CHECK (begun IN (0,1));
-- What to ask again in the other browser. It is deleted with the prompt, and kept only while the
-- task waits for a browser that can do it.
ALTER TABLE job_applier_assistant_tasks ADD COLUMN request TEXT;
ALTER TABLE job_applier_assistant_tasks ADD COLUMN moves INTEGER NOT NULL DEFAULT 0;
