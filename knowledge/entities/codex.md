---
type: entity
title: Job Applier Codex actions
resource: func:readSubmittedApplication, func:focusApplication, func:claimAssistantTurn, func:chooseTurnAssistant, func:startAssistantTurn, func:checkAssistantTurn, func:saveAssistantTurn, func:settleAssistantTurn, func:publishCodexOutcome, func:startSavedRequests, func:runCodexTurn, func:getCodexStatus, func:dispatchCodex, workflow:dispatchCodex
---

# Job Applier Codex actions

Each explicit capture, fill, assessment or outreach draft has a request ID. One `dispatchCodex` run carries it: wait for the job, choose its assistant, give it one task, wait for the answer without holding a step, save the checked result, publish the outcome. ChatGPT answers inside the first step and Claude collects the task from the queue. A second request for the same job waits. A blocked request ends as a failed run. If the app dies during a turn, Pikku fails that run without running its `catch`. A one-minute schedule then starts the request’s next run, which settles the lost turn once the old run has ended: a read-only turn is asked one more time, and an interrupted fill is blocked for manual review. The editor can show the status and open the thread while the worker is running.

An active browser request authorizes browser access for that task. Use available browsers for discovery. Capture and fill in the dedicated Brave window with the pinned Job Applier tracker. Open it if absent. Reuse the matching application and stop on ambiguity. Never grant access to unrelated apps or change system permissions.

## Scenarios

- When the user captures a matching application, store its ordered questions, choices, required flags and original prompts with the job and form IDs. Enable the cover letter step only when a submission field accepts it.
- When a question matches an approved reusable fact, link the occurrence to the source revision. Show the suggestion above the answer. Preserve the employer’s question and ignore ambiguous matches, incompatible options and revoked revisions.
- When the user edits or clears an answer, save the change locally without starting a browser action. Reopening the page restores saved [form evidence](evidence.md).
- When the user selects Save and fill out, check the exact live page and approved answer revisions again before entering answers. Give the agent one field at a time through `form-steps.ts`, which reads the saved form and progress on every call, including checked PDFs and the required recruitment privacy acknowledgment. Persist only the field number, status, attempt count, timestamp and issue category. Warn after 30 seconds without activity and ask the same turn to diagnose. Recheck before retrying and stop after three attempts per field. Report readiness only when all assignments and required fields are verified, validation passes and Next or Submit is visible. Never advance, submit or send outreach.
- When the user requests an assessment, score the requested document revision using all requirements and verify the cited passages before saving.
- When Brave reports that the extension lacks access to file URLs, show the setup instructions and documentation link again. Continue with unrelated fields. Never count an incomplete upload as ready.
- When a user switches screens, the pinned activity tray keeps pending jobs and their progress visible. A verified final page adds a single Review and submit action. The tray alone displays this action. Show in browser focuses a matching open macOS tab without reloading or submitting it.

- When the user confirms an external submission in the tray, record the local date and timestamp once, preserve the saved documents and original questions with answer revision IDs, and lock steps 1–3. Outreach stays editable. Confirmation never submits to the employer.
- When a user accepts an unchanged reusable answer, store its revision ID on the original form field. Editing a job-specific answer leaves other applications unchanged.

## Local form fixture

Serve `packages/functions/test/job-applier/fixtures` on loopback with `python3 -m http.server 17413 --bind 127.0.0.1` from that directory. Use synthetic data at `http://127.0.0.1:17413/screening-form.html`. Load with the fragment `#next` to test a continuation page. No form data leaves the page.
