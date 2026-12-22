---
type: entity
title: Job Applier Codex actions
resource: func:respondToBrave, func:runCodexTurn, func:getCodexStatus, func:recoverCodexTurns, func:dispatchCodex, workflow:dispatchCodex
---

# Job Applier Codex actions

Each explicit capture, fill, assessment or outreach draft has a request ID. The worker claims it in SQLite and resumes the job’s Codex thread. The scheduler retries queued work and recovers interrupted reads. Interrupted fills require manual review. The editor can show the status and open the thread while the worker is running.

When Computer Use requests access to Brave, wait for a decision from the operator. Each decision applies to a single prompt. Denied or expired prompts stop browser work.

## Scenarios

- When the user captures a matching application in Brave, store its ordered questions, choices, required flags and original prompts with the job and form IDs. Enable the cover letter step only when a submission field accepts it.
- When a question matches an approved reusable fact, link the occurrence to the source revision. Show the suggestion above the answer. Preserve the employer’s question and ignore ambiguous matches, incompatible options and revoked revisions.
- When the user edits or clears an answer, save the change locally without starting a browser action. Reopening the page restores saved [form evidence](evidence.md).
- When the user selects Save and fill out, check the exact live page and approved answer revisions again before entering answers. Never submit the form or send outreach.
- When the user requests an assessment, score the requested document revision using all requirements and verify the cited passages before saving.
