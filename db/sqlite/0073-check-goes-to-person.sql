-- A human check on an application page moves the request to the person's own browser. All of this
-- stays with the request, so that a restart goes on in the right place.
-- The browser that has it now, or had it last.
ALTER TABLE job_applier_codex_runs ADD COLUMN browser TEXT CHECK (browser IN ('background','person'));
-- Why it left the background browser. Nothing but a human check moves a form that was begun.
ALTER TABLE job_applier_codex_runs ADD COLUMN moved_for TEXT CHECK (moved_for IN ('humanCheck'));
-- What only the person can do now: the check in their own browser, or opening that browser.
ALTER TABLE job_applier_codex_runs ADD COLUMN waits_for TEXT CHECK (waits_for IN ('humanCheck','browser'));
-- 1 once a click left the form's page. The application may have been sent, so it is never entered again.
ALTER TABLE job_applier_codex_runs ADD COLUMN may_be_sent INTEGER NOT NULL DEFAULT 0 CHECK (may_be_sent IN (0,1));
