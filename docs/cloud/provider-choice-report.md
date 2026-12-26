# Choosing ChatGPT or Claude: report

Branch `cloud/provider-choice`, started from `origin/feat/apply-app` at `cbaa0d4`. No PR, nothing merged. No migration was needed.

## What was built

**The choice**

- On first launch a Settings sheet opens. With both apps installed it asks "Which should Job Applier use, ChatGPT or Claude?" and shows the state of each. With one, it checks that one and picks it when it is ready. With neither, it says what to install, and the tracker stays usable behind it.
- Each failed part has its own message and fix: not installed, did not start, signed out, out of quota, no plugin, no main thread, thread not listening, no answer to the test task.
- Programs are found by fixed absolute path behind an injectable detector (`providers/detect.ts`). A bare `codex` on PATH is no longer used. With one app installed, no process is started for the other. The `claude` command line is never used.
- The choice is saved in `local/settings.json`. A file that cannot be read is copied to `settings.json.unreadable`, and the app asks again instead of guessing.
- `bun run job-applier setup --json` returns the next question and takes `--answer`. It also binds the main thread through the existing lead commands. `bun run lead setup` does the same.
- The choice can be changed later under Settings.

**Writing, reviews and assessments** go through the provider interface as Pikku workflows. Each run records its provider and finishes there. The writing and review prompts were compared with the old code for four synthetic inputs (résumé and letter, with and without a voice reference) and are byte for byte the same.

**Mail and browser work** still runs on Codex only. With Claude chosen, Forms, Outreach, Tracker and Check email say it is not available with Claude yet, and the server refuses too, including requests queued before the switch and schedules.

**`queueAssessment`**: `feat/pikku-upgrade` is not on the remote, so this was written from the plan's description, not ported.

## Commits

| Commit    | What                                                                            |
| --------- | ------------------------------------------------------------------------------- |
| `04353f3` | The choice, detection, checks and `setup` command                               |
| `74b80ec` | Writing and reviews on the chosen assistant; refusals for mail and browser work |
| `db8ec90` | Setup sheet and notices                                                         |
| `cb582eb` | Keyboard focus in setup; an assistant that cannot start                         |
| `83dcd94` | Review fixes and the setup section in `INBOX-WORKFLOW.md`                       |

This report is the commit after those.

## Check results

Run on Linux at `83dcd94`.

| Check                                 | Result                                                |
| ------------------------------------- | ----------------------------------------------------- |
| `pikku all`                           | exit 0, 84 routes, 16 workflows, PKU563 warnings only |
| `bun run lint`                        | exit 0, 22 warnings                                   |
| `bun run format:check`                | exit 0                                                |
| app `tsc`, app lint and control audit | exit 0, 2 pass                                        |
| functions `tsc`                       | exit 0                                                |
| `pikku i18n list`                     | exit 0, 781 and 15 keys, nothing missing              |
| `pikku validate`                      | **exit 1**, 19 errors, 219 warnings                   |

18 of the 19 `validate` errors are in files this branch does not change, or are the migration numbering gap 29 to 30. One is new: `setup-machine.test.ts` imports `@pikku/core/state`, as three existing test helpers do. The untouched commit's own total was not measured.

| Tests                                                                                                             | Pass | Fail |
| ----------------------------------------------------------------------------------------------------------------- | ---- | ---- |
| New: detect 4, settings 11, setup 14, terminal-setup 5, document-tasks 7, review-tasks 12                         | 53   | 0    |
| registry 8, task-queue 10, codex-text 46, fake-provider 15, text-task-workflow 7, claude-plugin 10                | 96   | 0    |
| generation 8, assessment 4, tracker 21, inbox 14, outreach 18, mail-isolation 12, thread-cleanup 1, start-once 15 | 93   | 0    |
| app activity 3, app preview 3, lead 1, pikku-native 1, provider-boundary 1                                        | 9    | 0    |
| claude-desktop                                                                                                    | 19   | 1    |
| retries                                                                                                           | 2    | 1    |
| preview                                                                                                           | 8    | 1    |
| preview-server                                                                                                    | 2    | 1    |
| recover                                                                                                           | 19   | 1    |

The five failing tests also failed on untouched `cbaa0d4`:

- `claude-desktop`: "status says what it can see…" needs the macOS `plutil`.
- `retries`: "only local storage steps…" names three `sheet-sync.workflow.ts` steps.
- `preview`: "without the flag…" fails on `browserFocus`, which needs macOS.
- `preview-server`: "the same data does start work…" expects "1 sleeps woken".
- `recover`: "preview neither resumes a copied run…".

`provider-boundary` failed before and now passes, because its baseline was stale and has been lowered.

**Headless browser**, on a real server with stand-in apps and empty trackers: none, one and both installed. Checked: the sheet opening itself, Tab staying inside, Enter to choose, Escape returning focus to Settings, no reopening after a reload, switching assistants, and a phone-width layout. The notices on Forms, Outreach and Tracker were checked with Claude chosen. The Check email notice was not opened in the browser, because it needs a configured mailbox.

## Review findings and fixes

| Tried                                                     | Found                                                          | Now                                                                                                                |
| --------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Provider removed while its work waits                     | Work ended as "interrupted"                                    | Ends as unavailable and names the app. The other one is not used                                                   |
| Program gone or not runnable at check                     | Setup failed with a generic error                              | Says it did not start                                                                                              |
| Preview copy                                              | The new check answered before the preview refusal              | The preview refusal comes first                                                                                    |
| Preview guard test                                        | Setup's local request was not on the list of known connections | Added to the list. **Please confirm this**, as it widens a safety list. The address must be 127.0.0.1 or localhost |
| Refusing queued browser work                              | Threw a plain `Error`, which lint rejects                      | Throws a typed error                                                                                               |
| Keyboard use                                              | Focus was lost after choosing                                  | Moves to "Check again" on the same card                                                                            |
| Signed-out writing                                        | Failure took 5 seconds to show                                 | Shows in about one                                                                                                 |
| Change of choice mid-run                                  | No fault                                                       | The run finishes where it began                                                                                    |
| App killed during a check                                 | No fault                                                       | The check resumes by itself, about a minute after restart                                                          |
| Out of quota, signed out, both, neither, corrupt settings | No further fault                                               | Covered by the new tests                                                                                           |

## Files other agents also change

- **Résumé learning:** `document-model.ts` is split into request and accept functions, with the wording unchanged. Also `outline.schemas.ts`, `document.function.ts`, `document.workflow.ts`, `outline.function.ts`, `Generation.tsx` and `Requirements.tsx`.
- **Test refactor:** four existing tests were edited.
  - `registry.test.ts`: only an installed provider is used.
  - `tracker.test.ts`: adds migration `0026`.
  - `recover.test.ts`: one stand-in reply.
  - `preview.test.ts`: the list entry above.
- **Automatic updates and Mac installer:** none of their listed files were changed. `job-applier/storage.ts` was, which is not `lib/storage.ts`.
- **Shared:** `en.json` (new keys start with `provider__`), `AppShell.tsx`, `scripts/lead.ts`, `provider-boundary-baseline.json`.

## To check on the owner's Mac

Use a copy with fresh `JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR` folders, and never port 7104.

1. Open the packaged app from Finder with both apps installed. Both are found and the question appears.
2. Choose ChatGPT. The test task answers and it reads "Ready". Sign out and check again: it says to sign in.
3. Choose Claude without the plugin, then with it, then with a main thread. Each step shows its own message and ends at "Ready".
4. With only one app installed, Activity Monitor shows no process for the other.
5. With Claude chosen, generate a synthetic résumé draft and request a review. Both run in the Claude app, and no `codex` process starts.
6. Switch to ChatGPT while a Claude draft waits. The draft still finishes on Claude.
7. With Claude chosen, open Check email with a mailbox configured. It says it is not available and starts nothing.
8. Run `bun run job-applier setup --json` in a ChatGPT thread and a Claude thread, through to a bound main thread.
9. In the packaged app, run `bun lead.mjs setup`.
10. Run the four test files above that fail only on Linux: `claude-desktop`, `preview`, `preview-server` and `recover`.

## Not done, and known limits

- Real detection, sign-in and quota messages are untested here.
- The packaged copy's own instructions do not mention `setup` yet, because `scripts/package-*` belongs to another agent.
- `bun run job-applier setup` cannot run with `PIKKU_DATA_DIR` set to the folder a running app holds. It exits with code 75, like the other commands. Use `lead setup` there: it does not open the data folder.
- A Claude review that waits for hours holds that job's one assistant slot. Documents wait up to 12 hours.
- Outreach messages approved before a switch to Claude stay approved, and would be sent after switching back to ChatGPT.
- With Claude chosen, starring a job does not download its listing.
- Some existing labels still say "Codex", such as "Capture with Codex". That button is disabled with Claude.
- Document runs saved by the old version finish on Codex, where they began.
