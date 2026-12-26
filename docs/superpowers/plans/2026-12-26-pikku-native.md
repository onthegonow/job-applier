# Job Applier Pikku-Native Migration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace hand-rolled leases, retries and recovery schedules with Pikku's own, without ever repeating a message, form entry or email.

**Global Constraints:** those in `2026-12-26-foundation.md` apply here unchanged, including "Pikku native, no hand-rolled substitutes".

**Basis:** code at `b65899d` and `@pikku/core` 0.12.175. Crash behaviour was read from the package source, because the docs are silent or say otherwise. Item 1 was also executed.

Every task ends with the same steps:

- [ ] **Step 1: Write the failing tests** it lists. **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement. Step 4: Run tests and checks**, and lower `pikku-native-baseline.json` for the files it cleaned. **Step 5: Commit** with its message.

## What every builder here must know

1. **A step running when the app dies.** With `retries: 0` Pikku does not run it again: the step fails with `WorkflowStepLeaseExpiredError` and the run fails. With one or more retries left it runs again as a new attempt. With no `retries` given the default is 5, so it runs again (`takeBackLostInlineStep`). Every step with an outside effect writes `retries: 0`.
2. **After that failure no later step runs.** A row left as `running` or `sending` stays that way. Wrap the effect step in `try`/`catch` in the workflow body, settle the row in a step inside the `catch`, then `throw new Error(...)` so run history shows the failure. `finally` is refused by the compiler. **The `catch` runs for ordinary errors only.** `WorkflowStepLeaseExpiredError` counts as control flow (`workflow-control-flow.js`), so after a crash the `catch` never runs. A schedule or startup check must start a follow-up run through `nextRun` with `when-finished`; its first step settles rows held by a run that has ended or no longer exists, and never repeats an outside effect. Prove it with a test that kills the process.
3. **A claim must recognise its own run.** Otherwise a step that runs again finds nothing to claim and reports success. Claim by `workflow.runId`, not by a random token or a clock.
4. **Timing.** Expect a crashed step to settle 30 to 90 s after restart.
5. **Unfinished runs keep their old graph.** Every function an old graph names (`runOutreachBatch`, `scanApplicationMail`, `renderCompletedLetter`, `researchCompany`, `indexApplicationRecords`) and every workflow name stays registered for one release. A missing function suspends the run; a missing workflow fails it.
6. **Pikku only recovers runs that exist.** It cannot see work that was saved when the app died before `startWorkflow`. Task 1 and a startup check close that gap.
7. **`scripts/pikku-native.test.ts` counts `content.writeFile(` as hand-rolled,** because its pattern matches any `writeFile(`. Exempt the `content` service before Tasks 2 and 6.

## How this runs (decided 2026-12-26)

These tasks run in parallel, not one after another. "Starts after" lines below now only say which branches to expect merge conflicts with.

| Task                              | Branch                                     | Migration |
| --------------------------------- | ------------------------------------------ | --------- |
| 1 `nextRun`                       | `feat/apply-start`, merged into the others | 0031      |
| 2 Outreach, without portraits     | `feat/apply-outreach`                      | 0028      |
| 3 Letter PDFs, 4 Company research | `feat/apply-recovery`                      | 0030      |
| 5 Sheets                          | `feat/apply-sheets`                        | 0029      |
| 6 File storage, plus portraits    | after 2 merges                             | next free |

One ruling differs from the text below: in Task 5 the 15-minute approval ticket does not stay in memory, because a restart loses it. It becomes a wait inside the workflow.

## Which schedules go

| Schedule                                  | Does Pikku's recovery cover it?                                                     | Decision                                                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `recoverCodexTurns`, every minute         | Started runs only                                                                   | In flight on `feat/apply-pikku` with `codex-queue.ts`, `codex-actions.ts` and `dispatchCodex`; no task here |
| `recoverOutreach`, every minute           | Started runs only.                                                                  | Delete; Task 2 adds an hourly schedule that only starts the 6-hourly reply check                            |
| `recoverLetterPdfs`, every minute         | Started runs only                                                                   | Delete; Task 3 checks once at startup                                                                       |
| `recoverCompanyResearch`, every 5 minutes | Started runs only. It also indexes captures and receipts written by other processes | Delete; Task 4 checks at startup and after each capture                                                     |
| `pollInbox`, `pollOutcomes`               | Not recovery                                                                        | Stay. `pollInbox` only starts a workflow                                                                    |

## What stays

- Outreach `claim`, `verify`, `sent`, the `uncertain` state, approval bound to the exact text, and the duplicate check.
- Unique event keys, the mail cursor, `researchKey`, and the Sheets baseline, conflict, revision and reread checks.
- `lockedApplication` file locks, because agents and scripts edit those files from other processes. Child process timeouts.

## Changes to existing tasks (no new task)

- **Features Task 3 (inbox lease), `feat/apply-features`.** Replace "Keep the mailbox lease and renew it for every batch" with: _One check per mailbox at a time, through `nextRun` with the key `inbox:<hash of the mailbox>` (never the address, because the key shows in run IDs); a second click joins the running check. Delete `leaseId`, `leaseUntil`, `expireInboxWorker`, the "busy" test and the worker's own retry. Leave the old columns unread._ Replace "`nextStep` decides what follows" with: _Each step has a literal `retries`. A step that fails throws, after saving `lastError`; it never returns the error as data. When a tool was used, the step returns `stopped` and the body throws, so nothing retries it. The next automatic check is due from the last success, not the last attempt; after a failure, wait 30 minutes._ Add tests for a crash in each step, a click during a check, and a failed check shown as failed.
  Today a crash or error blocks the mailbox for 15 minutes and delays the next automatic check by up to 8 hours, and a failed check is recorded as completed (`inbox.ts:58-77`, `:208`). No mail is lost, because the cursor does not move. If it lands before Task 1, it creates `nextRun`.
- **Providers Task 6 (browser work), `feat/apply-providers`.** "One browser task runs at a time" must not be a new time-based lease. Use the claim described in Task 2 below, shared by all browser work.
- **Mac Task 3 (first run), `feat/apply-tauri`.** `PIKKU_CONTENT_SIGNING_KEY` is already created beside `BETTER_AUTH_SECRET` in `settings.rs`. Keep both when moving to the Keychain: the packaged server does not start without it.
- **Mac Task 4 and Foundation Task 6 (kill tests).** Expect a killed `retries: 0` step to fail its run, settle its row and make one outside call.

### Task 1: Start saved work exactly once

**Starts after:** `feat/apply-pikku` has merged. If it already ships an equivalent helper, use that and skip this task. The migration takes the next free number from `feat/apply-features`.

**Files:** Create `packages/functions/src/lib/start-once.ts`, `db/sqlite/NNNN-run-keys.sql` (`job_applier_run_keys`: `run_key` primary key, `run_id`); Test `packages/functions/test/lib/start-once.test.ts`

**Interface, produced:**

```ts
export async function nextRun(
  services: Pick<SingletonServices, 'kysely' | 'workflowService'>,
  work: { workflow: string; key: string; again: 'never' | 'when-finished' },
): Promise<{ runId: string; start?: { runId: string } }>

// In the handler, with the workflow's literal name (Pikku refuses a handler that passes `rpc` on, PKU942):
const next = await nextRun({ kysely, workflowService }, { workflow: 'x', key, again })
if (next.start) {
  try {
    await rpc.startWorkflow('x', input, next.start)
  } catch (error) {
    if (!(await workflowService.getRun(next.runId))) throw error
  }
}
```

- A run that has not ended is always returned, never doubled. `again` decides what happens once it has ended: `never` returns it, `when-finished` starts a new one.
- The new run's ID is the key plus a hash of the previous run's ID. Two callers, or a caller that died before saving, arrive at the same ID.
- Save only a run that `getRun` has found. Never call it inside a database transaction. Keep personal details out of keys, because they become part of the run ID.
- Pikku's SQLite store raises a primary-key error when two callers insert the same ID at once. On an error, return the run if it exists; otherwise rethrow.

**Failing tests:** on a real temporary SQLite workflow store: two callers at once; a crash after the run is created and before the key is saved; each `again` value after success and after failure; an unrelated start error.
**Commit:** `Start saved work exactly once`

### Task 2: Outreach as a real workflow

**Starts after:** Task 1 and `feat/apply-providers` (owns `outreach*`), with `feat/apply-features` for the migration number. Also `feat/apply-tauri` (owns `lifecycle.ts` and `pikku.config.json`).

**Today:** one step does recovery, search, sending and reply checks, catches every error and returns success (`outreach.ts:380-420`), so failed LinkedIn work shows as completed. State and a 6-minute lease live in `local/outreach/queue.json`.

**Files:** Create `db/sqlite/NNNN-outreach.sql`, `functions/editor/outreach-steps.function.ts`; Modify `outreach.ts`, `outreach-search.ts`, `outreach.function.ts`, `wirings/outreach.{workflow,scheduler}.ts`, `lifecycle.ts`, `pikku.config.json` (bucket `portraits`); Test `packages/functions/test/job-applier/outreach.test.ts`

- **Storage.** One row per job's board and one browser-claim row with `run_id`. Each state change is one transaction.
- **Import, once.** In one transaction, copy `queue.json` into the tables and write an "imported" marker. `sending` becomes `uncertain`; `queued` keeps its approved text and revision. Then rename the file to `queue.imported.json`; startup finishes an interrupted rename. Never import twice: an old file still says `queued` for messages since sent.
- **Browser claim.** `workflow.waitFor` checks `claimBrowser({ runId })`. It succeeds if the claim is free, already this run's, or held by a run that has ended. If the wait times out, its leads become `blocked` and the run throws.
- **Workflow.** Wait 15 s for other approvals; claim the browser; `Choose approved messages`; `Send approved messages` (`retries: 0`); `Record the outcome`; release the browser. Search and reply check are separate steps in their own branch.
- **On failure,** the `catch` runs `Settle interrupted outreach`: this run's `sending` leads become `uncertain`, its unclaimed leads become `blocked`, the event is written, the browser is released, and the run throws.
- Only `queued` leads are chosen. Only a person can move an `uncertain` one.
- **Starting.** Approve uses `nextRun`, keyed by the sorted approved revisions, with `when-finished`, so a person can approve a `blocked` lead again. Startup uses `never`; a `queued` lead whose run has ended becomes `blocked`, not sent.
- `runOutreachBatch` stays registered for old runs. It starts the new workflow through `nextRun` and touches no browser.
- **Portraits** move from base64 text to `content`, bucket `portraits`, as `<sha256>.<ext>`, with the key on the lead. Task 6 has the write rules.

**Failing tests:** with a fake browser that records every call: killed before claim, after claim, after verify and after Send, each with at most one send and `uncertain` from claim onward; a crash between approval and start sends once; two approvals at once; browser held by a dead run; import run twice; import killed before the rename; an old unfinished run after the upgrade; a failed search shown as failed in run history.
**Commit:** `Run LinkedIn outreach as a durable workflow`

### Task 3: Letter PDFs without a task file

**Starts after:** Task 1, `feat/plate-editor` (changes `letters.ts`) and `feat/apply-tauri` (owns `lifecycle.ts`).

**Today:** `letter-pdf-task.json` is a private lease and status (`letters.ts:439-481`). A letter that cannot be rendered is retried about every 5 minutes for ever.

**Files:** Modify `letters.ts`, `letter-pdf.ts`, `letter-pdf.function.ts`, `letter.function.ts`, `tracker.function.ts`, `document.function.ts`, `lifecycle.ts`; Delete `wirings/letter-pdf.scheduler.ts`; Test the existing letter PDF tests

- Key `letter-pdf:<jobId>:<version>`. Saving, checking **Cover letter** complete, or **Try again** uses `when-finished`, because unchecking and rechecking keeps the same version. Startup uses `never`, except when that run succeeded and the PDF is now missing.
- The PDF's status is `ready` from the file and its hash; otherwise it comes from the run. Delete `pdfTask`, `taskState` and `claimLetterPdf`.
- One startup pass compares completed letters with their files.

**Failing tests:** a crash between save and start; a permanent failure started once across three restarts; **Try again**; uncheck and recheck; a deleted PDF; two quick saves.
**Commit:** `Let the workflow own letter PDF retries`

### Task 4: Company research without a recovery schedule

**Starts after:** Task 1, `feat/apply-features` (changes `companies.ts`) and `feat/apply-tauri` (owns `lifecycle.ts`).

**Today:** `researchDue` is a private retry timer (`companies.ts:109`, `:159-173`). Research that keeps throwing is started again about every 15 minutes for ever, and one failure marks the whole indexing run failed (`company.workflow.ts:46`).

**Files:** Modify `companies.ts`, `company.function.ts`, `company.workflow.ts`, `scout.ts` callers, `lifecycle.ts`; Delete `wirings/company.scheduler.ts`; Test existing company tests

- Indexing starts one `researchCompany` run per employer, key `company-research:<researchKey>`, `again: 'never'`. It does not wait for them.
- `researchDue` only means "not finished". When retries run out, the `catch` clears it and the run fails. A new submission makes a new `researchKey`.
- Find every place that saves a capture or a confirmed receipt, including processes outside the server, and make it start indexing. If one cannot, keep an hourly schedule that only starts `reconcileApplications`, and report it.

**Failing tests:** one failing employer beside a good one; a crash after the submission is saved; three restarts after a permanent failure; a receipt written while the server is off.
**Commit:** `Research each employer in its own workflow`

### Task 5: Sheets sync as a workflow

**Starts after:** Task 1 and `feat/apply-features` (owns the tracker and migrations). `local-sheet-store.ts` also changes on `feat/apply-preview`, which must merge first.

**Today:** a sync runs inside one request under a 120-second lease that is never renewed (`local-sheet-store.ts:47`, `:314-332`). A slow sync can overlap a second one, and a crash leaves no trace. The next sync compares both sides, so rows are not normally lost.

**Files:** Create `wirings/sheet-sync.workflow.ts`; Modify `local-sheet-store.ts`, `sheet-sync.function.ts`; Test `local-sheet-store.test.ts`

- Key `sheet-sync`, `when-finished`: a second request joins the running sync. Steps: `Compare both sides`, `Write changed rows`, `Confirm written rows`. Outputs hold no cells.
- The write step rereads first. It has `retries: 0`, because an added row's position may have moved; the next sync compares again and finds a row already written.
- Stop using the lease columns; leave them in the table. The connector plan and its 15-minute ticket stay.

**Failing tests:** two requests at once; a sync longer than 120 seconds; killed after the write, then one more sync adds no duplicate; the sheet edited in between.
**Commit:** `Sync Google Sheets in a workflow`

### Task 6: Store the app's own files through Pikku

**Starts after:** Task 2, `feat/apply-tauri` (owns `pikku.config.json` and `services.ts`) and `feat/apply-preview` (owns `scripts/preview-data.ts`).

| Files                                                                                        | Owner                              | Decision                                                 |
| -------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------- |
| LinkedIn portraits                                                                           | App                                | `content`, in Task 2                                     |
| Captured form pages (`local/submission-forms`), capture batches (`local/inbox/<batch>.json`) | App                                | `content`, this task                                     |
| Saved job postings (`outputs/opportunity-scout/archive`)                                     | App writes, person and agents open | Stay                                                     |
| Exported résumé and letter PDFs, `profile.json`, letter profile and voice                    | Person                             | Stay                                                     |
| Per-application JSON, such as `target.json` and drafts                                       | App records                        | Stay for now; they belong in the database, not `content` |

**Why postings stay:** `job_applier_jobs.archive_path`, `jobs.json` and the archive's index name them by path, agents read them by path, and `PLAN.md` tells the person to restore that folder on a new Mac. Moving them breaks all that and fixes no failure. **Why JSON records stay:** writes are atomic and locked, and their code is still being changed.

**Files:** Modify `pikku.config.json` (buckets `form-pages`, `captures`), `forms.ts`, `scout.ts`, `download.ts`, `scripts/preview-data.ts`; Test the matching suites

- **Writes.** `content.writeFile` returns `false` on failure and does not write atomically. Name files by hash or batch ID, check the result and the hash, then save the key on the row.
- **Old data.** Read `content` first, then the old path. Copy an old file when it is next read; leave the original. No bulk move.
- **Limits.** The 10 MB `sizeLimit` applies to HTTP uploads, not these writes. `content` does not set mode 0600, so keep its folder at 0700.
- **Copying data.** `preview-data.ts` copies a fixed list with no `content` folder. Add it (`.pikku-runtime/content` in a checkout, `PIKKU_DATA_DIR/content` when packaged). A copy with a new signing key still opens them, because rows hold keys, not signed links.

**Failing tests:** a failed write leaves no key on the row; an old path still opens; a copied installation opens every file; a file name with `../` is refused.
**Commit:** `Store captured pages through Pikku's content service`
