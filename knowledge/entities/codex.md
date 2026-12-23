---
type: entity
title: Job Applier Codex actions
resource: func:runCodexTurn, func:getCodexStatus, func:recoverCodexTurns, func:dispatchCodex, workflow:dispatchCodex
---

# Job Applier Codex actions

Each explicit capture, fill, assessment or outreach draft has a request ID. The worker claims it in SQLite and resumes the job’s Codex thread. The scheduler retries queued work and recovers interrupted reads. Interrupted fills require manual review. The editor can show the status and open the thread while the worker is running.

An active browser request authorizes browser access for that task. Use available browsers for discovery. Capture and fill in the dedicated Brave window with the pinned Job Applier tracker. Open it if absent. Reuse the matching application and stop on ambiguity. Never grant access to unrelated apps or change system permissions.

## Scenarios

- When the user captures a matching application, store its ordered questions, choices, required flags and original prompts with the job and form IDs. Enable the cover letter step only when a submission field accepts it.
- When a question matches an approved reusable fact, link the occurrence to the source revision. Show the suggestion above the answer. Preserve the employer’s question and ignore ambiguous matches, incompatible options and revoked revisions.
- When the user edits or clears an answer, save the change locally without starting a browser action. Reopening the page restores saved [form evidence](evidence.md).
- When the user selects Save and fill out, check the exact live page and approved answer revisions again before entering answers. Report the browser, number of fields filled and whether the form shows a next page, a final submit button or neither. Never advance, submit or send outreach.
- When the user requests an assessment, score the requested document revision using all requirements and verify the cited passages before saving.
