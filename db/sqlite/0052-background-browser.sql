-- Which browser this copy's browser work uses, in one row. No row means that nobody chose yet, and
-- the person's own browser is used. The sign-in itself stays in the browser's own folder.
CREATE TABLE job_applier_background_browser (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- 1 for Job Applier's own background browser, 0 for the person's browser.
  in_use INTEGER NOT NULL CHECK (in_use IN (0,1)),
  -- What the background browser last showed. Null until it was seen.
  linkedin TEXT CHECK (linkedin IN ('signed_in','signed_out')),
  checked_ms INTEGER
);
