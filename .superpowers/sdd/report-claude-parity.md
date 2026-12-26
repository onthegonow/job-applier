# FORMS: capture, fill, download and lead on either assistant

Status: DONE_WITH_CONCERNS

## Changed
- `dispatchCodex` has one path for every kind, reviews included: choose the assistant, ask (`retries: 0`), wait with `workflow.waitFor` (15s, 12h), save, and settle in the `catch`. `startAssistantTurn`, `checkAssistantTurn` and `saveAssistantTurn` replace the review-only steps, `askAssistantOnce` and `saveAssistantResult`.
- `form-steps.ts` answers both field calls. Each call reads the saved form, approved answers and `progressJson` again. Its context is `jobId`, `requestId` and `attempt`.
- Progress changes in one transaction (`changeProgress`). A repeated start returns the open field, a repeated report changes nothing, and a call out of turn is refused with `{stop: true, blocked}`.
- `beginFill` marks a fill as begun before the task exists, once. A lost fill ends blocked as `interrupted`.
- `captureListing` is split into `askForListing` and `checkListing`. A listing the app already received is used without a new task.
- `runCodexTurn` stays, because the released `dispatchCodex` (c5032e5) names it as a step. `startSavedRequests` calls it by name, which clears its PKU563.
- No migration. 0035 is unused.

## Deleted
`askAssistant`, `perform`, `saveTurnResult`, the review-only functions, the retry back-off timer (the assignment gives `waitSeconds` instead) and the `automationRefusal` check in the step.
Removed test in CORE's `review-tasks.test.ts`: "a browser request queued before the switch is blocked without starting anything". That behaviour is gone.

## Behaviour that differs from before
- Capture, download and lead may take 10 minutes instead of 5. A read whose answer has the wrong shape is asked once more by `startTask`.
- A listing's local intake link lasts 12 hours instead of 5 minutes, because Claude may collect the task late. It is random, takes one listing and works on this Mac only.
- A lead draft is still blocked if the job's tracker row changed since it was asked for. With Claude that window can be hours, so it will happen more often.
- A fill reuses only an earlier fill's ChatGPT thread, because only those are sure to have the field tools.

## Crash evidence (`recover.test.ts`, the real workflow and database in one process)
- Restart between two field calls: same field, same attempt, one task, finished as Ready to submit.
- Worker lost mid-fill: blocked, `interrupted`, never asked again. Cancelled mid-fill: no further field, task withdrawn.
- App dies before or after each step: one request to the assistant in every case.
- Old saved runs on the pre-0027 graph still finish or settle.
Both provider shapes are used: one that finishes in `start`, and one that waits for the test.

## Trial merge with CORE (31d772d), since undone
- One conflict, in `provider-boundary-baseline.json`: keep `codex-actions.ts` 3 (mine) and `codex-client.ts` 6 (CORE's).
- `kill-restart`, `recover` and `review-tasks`: 36 pass, 0 fail. Function types pass.
- A throwaway test, not committed, ran a fill through CORE's real queue and `answerAssistantTaskStep` with a synthetic worker. Killed and restarted between two field calls, it finished. With its claim lapsed, it ended blocked as `interrupted`, was not offered again, and the old claim token was refused.

## Not proven
- On this branch alone `kill-restart.test.ts` FAILS ("Timed out waiting for all three effects"), because browser work needs CORE's adapter. Merge CORE first.
- No real assistant or browser was used.
- Claude may be unable to move a whole LinkedIn listing's HTML between tabs unchanged. The prompt tells it to stop instead of shortening it.

## Tests
`bun --no-env-file test --parallel --timeout 60000 --preload ./packages/functions/test/lib/fixtures/unit-setup.ts` with recover, tracker, retries, fill-progress, forms, timing, start-once, preview, first-run, pause, review-tasks, provider-boundary and pikku-native: 113 pass, 0 fail. Function types, lint and format:check pass; lint prints warnings.
`pikku all --failOnError` still names the five interview functions, `generateDocument` and `reviewAndAmendDocument` (INTERVIEWS). `pikku validate` reports 48 errors and 264 warnings. None of the error lines names a file I changed; I did not compare the count with the branch point.
`pikku-workflow` says a trigger never calls `rpc.invoke`. `startSavedRequests` does, because the call only starts a workflow.
