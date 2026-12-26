# Smaller, faster tests

Branch `claude/great-brown-jsyy2a`, from `feat/apply-app` at `cbaa0d4`. No product code changed: only tests, fixtures, one `package.json` script and one stale entry in `provider-boundary-baseline.json`, which makes that check stricter.

## Result

| | Before | After |
|---|---|---|
| Every file run alone, added up | 1,091 s | 48 s |
| `bun run test:unit`, 4 cores | did not exist | 12 to 16 s |
| Results | 454 pass, 11 fail, 15 skipped | 433 pass, 5 fail, 15 skipped |

- `bun run test:unit` needs no setup. Each file gets its own temporary data folder, no real assistant can start, and nothing is left behind.
- **It is red today: 5 tests fail, and all 5 failed before.** One is a conflict in the product, listed first under “Product problems”. The other four are caused by this Linux container.
- `scripts/preview-data.test.ts` is the one file near the 5 second limit. It took 4.1 to 4.9 s, and 5.5 s once. Most of that is the real copy command, about 0.3 s per run on this disk.
- `mac-app` and `mac-pdf` are not in `test:unit`, because they need a Mac. The `test` script is unchanged.

## How the waiting went away

- **Crashes run inside the test process** (`fixtures/local-app.ts`). The app's database closes as it would in a killed process, its claims are expired in the test database, and a new app starts on the same file. The workflows, routes, queue and recovery are the real ones.
- **One real kill** (`kill-restart.test.ts`, 2.8 s). A real server is killed during a LinkedIn send, a form fill and a Sheets write, then started again. None of them is repeated.
- **Real times are checked separately** (`timing.test.ts`), because the other tests skip pauses. It checks every schedule, pause and wait, and that no retry waits longer than 10 seconds.
- **One database helper** built on Pikku's migrator replaces the hand-split SQL. The migrated file is prepared once per test file and copied.

**Slow script:** none. The real kill is fast enough for the ordinary run, so there is no `test:crash`.

## Deleted or merged tests

| Test | Covered now by, or why it is gone |
|---|---|
| recover: two killed-review tests | Merged into one |
| recover: waiting out the real 60 second claim | Pikku's own behaviour |
| recover and sheet-sync: preview cases | `preview-server.test.ts`, which holds an unfinished run of each kind |
| sheet-sync: “two requests share one sync” and “an edit saved while a sync writes” | Merged into one |
| letter-pdf: started once across three launches | One relaunch |
| letter-pdf: records from the old version | The product no longer reads them. Missing PDFs at launch: “a crash between the save and the workflow start…” |
| codex-text: 11 tests on tool items, early items, messages and mail | `mail-isolation.test.ts`, which grew from 12 to 14 tests |
| `fake-provider.test.ts` | It tested the fake. Its answer parsing cases are in `parse-answer.test.ts` |
| registry: an error keeps its code through a step | Pikku's own error storage |
| local-sheet-store: a lease from the old version | The store has no lease any more |
| preview: the flag uses the exact refusal | It compared a constant with itself. The wording is checked in `apps/app/test/preview.test.ts` |
| preview-data: “replaces only a copy it made” | Same checks, now at the end of “reads a cleanly closed database…” |
| `inbox-timeout.test.ts` | It needed an installed Codex. codex-text: “the real turn tells a deadline from a cancellation” |
| `workflow-host.test.ts` | An unused helper with no tests |

New or stricter checks:

- The Sheets write must have no retries.
- Interview mail cannot move an application back from an offer.
- A message approved while a run is starting can still be cancelled.
- The approval window has to pass before anything is sent.
- The schedules, pauses and waits in `timing.test.ts`.

`plate.test.ts` was left alone, because `AGENTS.md` says not to test the résumé editor. One of its three tests may check Plate more than our code.

## Break-it checks

I broke the product on purpose 56 times, ran the whole of `test:unit` each time, and restored it. The number is how many tests failed in addition to the five above.

| Area | What was broken | Failed |
|---|---|---|
| Preview | Fetch left open | 1 |
| Preview | Child processes left open | 1 |
| Preview | Raw sockets left open | 1 |
| Preview | Background work not held | 1 |
| Preview | Schedules start in a preview | 0 (see below) |
| Preview | Mixed folders accepted | 2 |
| Preview | Database outside the copy accepted | 1 |
| Preview | Marker ignored without the flag | 3 |
| Preview | Edits in a preview wait for the Sheet | 1 |
| Preview | Osascript runs any script | 1 |
| Preview | Schedules start in a preview, both guards removed | 1 |
| Preview copy | A copy torn by a write is accepted | 1 |
| Never twice | A killed send goes back to blocked, not uncertain | 5 |
| Never twice | A killed send is queued again | 5 |
| Never twice | An unconfirmed send ends as blocked | 1 |
| Never twice | The send step may repeat | 1 |
| Never twice | A killed fill is asked again | 3 |
| Never twice | A killed request is asked without limit | 3 |
| Never twice | The assistant step may repeat | 1 |
| Never twice | A live request is taken over | 1 |
| Never twice | The Sheets write may repeat | 1 |
| Never twice | Uncertain provider work is retried | 5 |
| Never twice | A killed fill is asked again, both guards removed | 4 |
| Never twice | Rows Google already has are not recognised | 4 |
| Never twice | The time to cancel a message is ignored | 1 |
| Mail isolation | Unconfirmed isolation accepted | 2 |
| Mail isolation | Tool items ignored | 11 |
| Mail isolation | Apps left on | 1 |
| Mail isolation | Isolation not asked for | 24 |
| Mail isolation | Only started items checked | 1 |
| Mail isolation | Mail is read on a thread with tools | 3 |
| Status rules | Old mail moves a newer decision | 6 |
| Status rules | An offer can go back to requested | 1 |
| Mail replay | Replay order ignored | 2 |
| Mail replay | Replay starts from the current status | 5 |
| Mail replay | A rejection from before the application counts | 1 |
| Locking | A second request for a job does not wait | 1 |
| Locking | A second server may open the folder | 1 |
| Locking | An unfinished run loses the browser | 2 |
| Locking | Two callers start two runs | 20 |
| Transcripts | A speaker needs no evidence | 3 |
| Transcripts | Subtitle times become words | 2 |
| Transcripts | The segment limit is not kept | 3 |
| Provider boundary | A provider is named outside the adapters | 1 |
| Retries | A step without retries | 1 |
| Native baseline | A new polling timer | 1 |
| Timing | The check for saved requests runs once a year | 1 |
| Timing | The check for unfinished syncs runs once a year | 1 |
| Timing | Approved messages leave 15 hours late | 1 |
| Timing | A waiting request looks again after 15 hours | 2 |
| Timing | A letter settles for an hour | 1 |
| Timing | A failed render waits three hours | 3 |
| Timing | The letter check at launch comes an hour late | 43 |
| Timing | The employer check at launch comes an hour late | 43 |
| Timing | The connector plan expires after a second | 1 |
| Crash window | An employer lookup is marked done before it starts | 2 |

- **Schedules in a preview are blocked in two places.** Removing one changes nothing. Removing both fails a test.
- **Two breaks were missed at first**, both gaps from before this work: retries on the Sheets write, and interview mail after an offer. The numbers above are from after the fix.

## Review by a fresh reviewer

The reviewer made 26 breaks of their own and compared the old and new tests. The areas that had to stay covered held. They found four real losses, all fixed:

| Found | Fix |
|---|---|
| A schedule, pause or launch check could be changed to hours without a failing test | `timing.test.ts`, and the test app refuses to start if a launch check is missing or late |
| The option that keeps a pause real never worked, which made two tests fail now and then | Fixed. The employer file then passed 60 of 60 runs |
| The crash just before a company lookup starts was tested at the wrong moment | The app now dies exactly when it would start that workflow |
| A torn database copy was noticed in only half the runs | Writing no longer rests until the first copy has begun. Noticed in 8 of 8 runs |

They also suspected that a plugin test could pass without the plugin ever asking a stopped server. It now waits until the plugin has asked twice.

Still not caught, before or now:

- The plugin waiter pausing 20 times longer.
- Pikku's recovery starting 25 seconds late in a preview.

A crash inside the test process keeps the program's memory. Only LinkedIn, form filling and the Sheet have a real kill.

## Product problems found, not fixed

1. **Sheet sync breaks the retry rule.** `sheet-sync.workflow.ts` gives `compareCatalogs` (lines 26 and 52) and `confirmCatalogRows` (line 64) three retries. `retries.test.ts` allows two unless a step only touches local storage. Either lower them or list the steps as local. `test:unit` stays red until this is decided.
2. **A fresh clone prints an error.** The last step of `bun install` runs `scripts/lead.ts status`, which fails with “Cannot find module '#pikku/error'” until `pikku bootstrap` has run.
3. **Suspected, not proven:** `unfinished()` in `outreach-run.ts` counts only running workflows as alive, while `codex-queue.ts` also counts suspended and compensating ones.

## What could not run on Linux

| Test | Why |
|---|---|
| `mac-app.test.ts` (8), `scripts/mac-pdf.test.ts` (4), `job-applier/mac-pdf.test.ts` (3) | Skipped off macOS |
| claude-desktop: “status says what it can see…” | Uses `/usr/bin/plutil`. Fails here |
| preview: “without the flag the same routes reach their recorders” | Browser focus does nothing off macOS. Fails here |
| applications: two tests that print a PDF | The container has another Chromium version. All 9 tests in the file pass with `PRINT_CHROMIUM=/opt/pw-browsers/chromium` |

The new suite has not been run on a Mac.

## Merging

`feat/apply-app` had no newer commits when this was written. I tried merging both other cloud branches in a scratch copy:

- **Learning** (`claude/affectionate-turing-40k15z`): no conflicts. Add `'suggestRules: Wait for the rules': '30s for 12h'` to `timing.test.ts`. Its own tests pass. One takes about 30 s, so the merged suite takes 37 s.
- **Updates** (`claude/awesome-turing-l6xry8`): conflicts in `apps/app/messages/en.json`, also without this branch. It started from an older commit, so its pause and bug report tests expect a step called `runCodexTurn` that the base has replaced, and the preview test still calls `latestRelease()`, which that branch removed. The same tests fail when it is merged with the base alone.

For later merges:

- A new schedule goes in `timing.test.ts` and `preview-server.test.ts`. A new pause or wait goes in `timing.test.ts`.
- `liveApp()` changed. Use `localApp()` for crash tests. `crash-server.ts`, `outreach-server.ts`, `sheet-server.ts` and `request-host.ts` are gone.

## Checks

| Command | Result |
|---|---|
| `bunx --bun pikku all` | Pass |
| `bunx tsc --noEmit` | Pass |
| `bun run lint` | Pass |
| `bun run format:check` | Pass |
| `pikku i18n list` | Pass, nothing missing |
| `tsc` and `lint` in `apps/app` | Pass |
| `pikku validate` | **Fails with 21 errors.** The base fails too, with about 18. The extra ones come from the new test helpers, which import from `@pikku/core` where I found no `#pikku` export to use instead |

## Time and tests per file

Seconds with each file run alone, start-up included.

| File | Before | Tests | After | Tests |
|---|---|---|---|---|
| `packages/functions/test/job-applier/recover.test.ts` | 319.61 | 19 pass, 1 fail | 3.59 | 18 pass |
| `packages/functions/test/job-applier/company-recovery.test.ts` | 233.90 | 5 pass | 1.65 | 5 pass |
| `packages/functions/test/job-applier/outreach-crash.test.ts` | 199.49 | 7 pass | 2.05 | 7 pass |
| `packages/functions/test/lib/preview-server.test.ts` | 117.23 | 2 pass, 1 fail | 3.22 | 2 pass |
| `scripts/preview-data.test.ts` | 63.75 | 6 pass, 1 fail | 4.07 | 6 pass |
| `packages/functions/test/job-applier/letter-pdf.test.ts` | 43.22 | 9 pass | 3.78 | 8 pass |
| `packages/functions/test/providers/text-task-workflow.test.ts` | 39.07 | 7 pass | 0.75 | 7 pass |
| `packages/functions/test/job-applier/sheet-sync.test.ts` | 30.93 | 7 pass, 1 fail | 1.42 | 6 pass |
| `packages/functions/test/providers/claude-plugin.test.ts` | 10.16 | 10 pass | 3.41 | 10 pass |
| `packages/functions/test/lib/start-once.test.ts` | 6.56 | 15 pass | 1.07 | 15 pass |
| `packages/functions/test/providers/claude-desktop.test.ts` | 4.17 | 19 pass, 1 fail | 2.47 | 19 pass, 1 fail |
| `packages/functions/test/providers/codex-text.test.ts` | 3.16 | 46 pass | 1.94 | 35 pass |
| `packages/functions/test/job-applier/applications.test.ts` | 2.19 | 7 pass, 2 fail | 1.38 | 7 pass, 2 fail |
| `packages/functions/test/lib/preview.test.ts` | 2.18 | 8 pass, 1 fail | 2.12 | 7 pass, 1 fail |
| `packages/functions/test/job-applier/outreach.test.ts` | 1.72 | 18 pass | 0.66 | 19 pass |
| `packages/functions/test/job-applier/mail-isolation.test.ts` | 1.12 | 12 pass | 0.90 | 14 pass |
| `packages/functions/test/job-applier/tracker.test.ts` | 1.06 | 21 pass | 1.04 | 21 pass |
| `packages/functions/test/job-applier/assessment.test.ts` | 1.05 | 4 pass | 0.95 | 4 pass |
| `packages/functions/test/providers/task-queue.test.ts` | 1.00 | 10 pass | 0.54 | 10 pass |
| `packages/functions/test/mail/mail-store.test.ts` | 0.77 | 21 pass | 0.76 | 21 pass |
| `packages/functions/test/scout.test.ts` | 0.70 | 5 pass | 0.66 | 5 pass |
| `packages/functions/test/job-applier/discovery-workflow.test.ts` | 0.64 | 2 pass | 0.43 | 2 pass |
| `packages/functions/test/providers/registry.test.ts` | 0.57 | 8 pass | 0.48 | 7 pass |
| `packages/functions/test/job-applier/drafts.test.ts` | 0.55 | 7 pass | 0.48 | 7 pass |
| `packages/functions/test/interviews/interview-store.test.ts` | 0.49 | 9 pass | 0.46 | 9 pass |
| `packages/functions/test/providers/workflow-host.test.ts` | 0.47 | 0 pass | – | – |
| `packages/functions/test/providers/assistant-server.test.ts` | 0.44 | 0 pass | 0.35 | 0 pass |
| `apps/app/test/plate.test.ts` | 0.43 | 3 pass | 0.20 | 3 pass |
| `packages/functions/test/job-applier/inbox.test.ts` | 0.43 | 14 pass | 0.59 | 14 pass |
| `packages/functions/test/job-applier/local-sheet-store.test.ts` | 0.37 | 8 pass | 0.46 | 7 pass |
| `packages/functions/test/job-applier/thread-cleanup.test.ts` | 0.35 | 1 pass | 0.36 | 1 pass |
| `packages/functions/test/job-applier/requirements.test.ts` | 0.32 | 7 pass | 0.25 | 7 pass |
| `packages/functions/test/lib/data-lock.test.ts` | 0.29 | 3 pass | 0.27 | 3 pass |
| `packages/functions/test/interviews/transcript-text.test.ts` | 0.24 | 19 pass | 0.18 | 19 pass |
| `scripts/mac-pdf.test.ts` | 0.21 | 0 pass, 4 skip | 0.18 | 0 pass, 4 skip |
| `packages/functions/test/job-applier/forms.test.ts` | 0.20 | 5 pass | 0.18 | 5 pass |
| `apps/app/test/controls.test.mjs` | 0.20 | 2 pass | 0.12 | 2 pass |
| `packages/functions/test/job-applier/generation.test.ts` | 0.18 | 8 pass | 0.16 | 8 pass |
| `packages/functions/test/job-applier/fill-progress.test.ts` | 0.14 | 5 pass | 0.14 | 5 pass |
| `packages/functions/test/providers/fake-provider.test.ts` | 0.14 | 15 pass | – | – |
| `packages/functions/test/lib/durable-storage.test.ts` | 0.13 | 4 pass | 0.28 | 4 pass |
| `scripts/inbox-timeout.test.ts` | 0.12 | 0 pass, 1 fail | – | – |
| `apps/app/test/preview.test.ts` | 0.12 | 3 pass | 0.08 | 3 pass |
| `packages/functions/test/job-applier/mac-pdf.test.ts` | 0.11 | 1 pass, 3 skip | 0.10 | 1 pass, 3 skip |
| `packages/functions/test/interviews/check-extraction.test.ts` | 0.10 | 5 pass | 0.07 | 5 pass |
| `apps/app/test/role-stats.test.ts` | 0.07 | 7 pass | 0.06 | 7 pass |
| `apps/app/test/comparison.test.ts` | 0.07 | 2 pass | 0.03 | 2 pass |
| `scripts/lead.test.ts` | 0.07 | 1 pass | 0.07 | 1 pass |
| `packages/functions/test/providers/policy.test.ts` | 0.06 | 25 pass | 0.05 | 25 pass |
| `scripts/provider-boundary.test.ts` | 0.06 | 0 pass, 1 fail | 0.04 | 1 pass |
| `packages/functions/test/job-applier/focus-application.test.ts` | 0.06 | 1 pass | 0.06 | 1 pass |
| `packages/functions/test/job-applier/application-status.test.ts` | 0.06 | 4 pass | 0.08 | 4 pass |
| `apps/app/test/table-layout.test.ts` | 0.05 | 2 pass | 0.05 | 2 pass |
| `scripts/pikku-native.test.ts` | 0.05 | 1 pass | 0.04 | 1 pass |
| `packages/functions/test/job-applier/updates.test.ts` | 0.05 | 3 pass | 0.05 | 3 pass |
| `apps/app/test/activity.test.ts` | 0.05 | 3 pass | 0.01 | 3 pass |
| `apps/app/test/coverage.test.mjs` | 0.05 | 7 pass | 0.04 | 7 pass |
| `packages/functions/test/job-applier/retries.test.ts` | 0.05 | 2 pass, 1 fail | 0.04 | 2 pass, 1 fail |
| `apps/app/test/edit-history.test.ts` | 0.04 | 3 pass | 0.03 | 3 pass |
| `packages/functions/test/preliminary.test.ts` | 0.03 | 1 pass | 0.02 | 1 pass |
| `scripts/mac-links.test.ts` | 0.02 | 3 pass | 0.01 | 3 pass |
| `scripts/mac-app.test.ts` | 0.01 | 0 pass, 8 skip | 0.01 | 0 pass, 8 skip |
| `apps/app/test/form-document.test.ts` | 0.01 | 2 pass | 0.01 | 2 pass |
| `packages/functions/test/providers/parse-answer.test.ts` | – | – | 0.05 | 3 pass |
| `packages/functions/test/job-applier/kill-restart.test.ts` | – | – | 2.77 | 1 pass |
| `packages/functions/test/lib/timing.test.ts` | – | – | 0.33 | 3 pass |
