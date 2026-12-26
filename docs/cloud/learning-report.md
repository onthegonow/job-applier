# Learning from accepted résumé edits: report

Branch `claude/affectionate-turing-40k15z`, rebased onto `feat/apply-app` at `cbaa0d4`. All data used was synthetic.

## Decide first

**The headline sentence is gone from the prompt, and nothing replaces it until you switch a rule on.** The same preference waits as a starter rule, switched off, on the **Résumé rules** page for each main résumé. Switch it on, or type your own version, before the next résumé is generated.

Only that sentence was removed, as asked. Phrases that referred to it are still there: “Tailor only the suffix”, “Use a different opening only when”, “For a headline exception”, and the reviewer's “Restore the preferred headline opening”. With no rule on, they point at nothing. They name no preference. I suggest removing them when résumé writing moves to the provider layer.

## What was built

| Task | Commit title                                                          | Result                                                                                              |
| ---- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1    | Record what the person decides about résumé suggestions               | Migration `0032`, suggestions stored when made, one row for each accept, reject, undo and hand edit |
| 2    | Send how each suggestion was decided, and why it was rejected         | Bulk size, opened, and an optional reason in the reply box                                          |
| 3    | Record how each suggestion ended at the résumé tick and at submission | Kept, reworded, reverted or pending                                                                 |
| 4    | Recover past résumé decisions from old runs, without a model          | `job-applier recover-decisions`, a dry run unless `--write` is given                                |
| 5    | Add résumé rules the person switches on, and the page that lists them | Rules page, prompt block, checks on learned rules                                                   |
| 6    | Suggest résumé rules from recorded decisions, on request              | Pikku workflow `suggestRules`, started by a button                                                  |
| 7    | Show how suggestions ended with and without learned rules             | Counts on the Rules page                                                                            |

Two more commits follow: the kill test, and the fixes from the review. Tasks 1 to 4 can be merged alone, by merging the fourth commit. The review fixes to outcomes (receipts, and a run made between two ticks) are in the last code commit, so they would not come with it.

How it behaves:

- A save finishes first. Recording then runs through Pikku's scheduler. A failure is logged by error name only and the save stands.
- A rule belongs to one main résumé. A pattern across résumés is its own entry and never changes a résumé's rules. Up to 12 can be on for each.
- Order when rules conflict: this résumé before patterns, typed before the rest, then the newest.
- Every fifth new job is written without learned rules, for comparison. Typed and starter rules still apply to it.
- Two rejects against a rule since it was switched on turn it off and mark it, so you are asked. A bulk click counts as half. Rejects marked “Not true” or “Not relevant” do not count.
- A learned rule needs three supporting decisions from two jobs, counted in code from the record. Bulk clicks alone are never enough. Edits accepted under a rule add no support.
- Learned rules are refused for numbers, known employers, job titles, any unexpected capitalised word, any name found in the résumé or the edits, and quotes that are not in the résumé. A sentence must open with a known plain word. This refuses some harmless rules too.

## How to try it in the app

1. Open an application's résumé step with suggestions. Accept one, reject one, and use Reply to give a reason with a reject.
2. Open **Résumé rules** in the résumé toolbar. Switch on a starter rule, or add one.
3. Regenerate. Suggestions the assistant ties to a rule show “Shaped by”.
4. Tick the résumé step. The counts table on the Rules page fills in.
5. After five customized résumés with decisions, **Suggest rules from my edits** becomes available. What it finds arrives switched off.
6. For past decisions, run `job-applier recover-decisions`. It prints counts only. Add `--write` to store them.

## Merge notes

Every hunk in a file on the in-flux list, against `cbaa0d4`:

| File                                                             | Change                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/functions/src/job-applier/tracker.ts`                  | +1 import after the `mail-store` import; +1 call, `await recordOutcomes(db, current, next, paths)`, after the transaction in `commitTracker`                                                                                                               |
| `packages/functions/src/functions/workflow/document.function.ts` | +2 imports. `generateDocument`: its one-line `func` becomes four lines that pass the rules on. `reviewAndAmendDocument`: `workflowStep` added to the `func` line, +1 line for the rules, the `reviewAndAmend` call takes them, +1 line `recordSuggestions` |
| `apps/app/src/components/AppShell.tsx`                           | One line changed: `&& path !== '/app/rules'` added to `const workflow`                                                                                                                                                                                     |
| `apps/app/messages/en.json`                                      | +78 keys (71 `rules__*`, then 7 `lab__*`) as one block before `lab__resume`, not at the end of the file, where other branches add theirs                                                                                                                   |

Nothing else on the list changed. No line was moved or reformatted.

- Files outside the list that others may touch: `companies.ts` (+1 import, and `indexRecords` records a submission confirmed by a receipt), `document-model.ts`, `drafts.ts` (one export), `resume.function.ts`, `application.cli.ts`.
- `document-model.ts`: one sentence removed, one block inserted, returned by `preferencesFor` in `learning/preferences.ts`. Moving it to the provider layer means passing the same string.
- `document.function.ts` conflicted with work that landed on `feat/apply-app` after I started. I rebased my unpushed commits instead of merging. The only resolution was keeping both `workflowService` and `workflowStep` on that line.
- Trial merges with `feat/apply-app` and `claude/great-brown-jsyy2a` are clean. `claude/awesome-turing-l6xry8` (updates) conflicts in `en.json`, but it has that conflict with `feat/apply-app` itself, without this branch.
- A later task may empty the workflow output: suggestions are already copied to `job_applier_learning_suggestions` in the review step.
- Migration numbers 0029 and 0030 are unused here. `pikku validate` reports that gap.
- Starts a process: `test/learning/rules-host.test.ts` only (a test). Uses the network: no file of mine directly. `functions/workflow/learning.function.ts` asks the assistant through the provider layer.
- Preview copy: asking for rules is tagged `outbound`, so it is refused. The preview also holds the scheduler, so edits there are saved but not recorded.

## Checks run

Bun 1.5.0, fresh temporary `JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR`, on the rebased code with the review fixes.

| Command                                                     | Result                                                                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile`                             | exit 0                                                                                                                                                    |
| `bunx --bun pikku bootstrap`                                | exit 0                                                                                                                                                    |
| `bun run build`                                             | exit 0                                                                                                                                                    |
| `bunx --bun pikku db codegen`                               | exit 0                                                                                                                                                    |
| `bunx --bun pikku all`                                      | exit 0                                                                                                                                                    |
| `bunx tsc --noEmit`                                         | exit 0                                                                                                                                                    |
| `bun run lint`                                              | exit 0                                                                                                                                                    |
| `bun run format:check`                                      | exit 0                                                                                                                                                    |
| `bun run tsc` and `bun run lint` in `apps/app`              | exit 0                                                                                                                                                    |
| `bunx --bun pikku i18n list`                                | exit 0                                                                                                                                                    |
| `bunx --bun pikku validate`                                 | **exit 1**, see below                                                                                                                                     |
| `scripts/pikku-native.test.ts`                              | pass                                                                                                                                                      |
| `scripts/provider-boundary.test.ts`                         | **fails, also on `cbaa0d4`**: `sheet-sync.function.ts` has 0 lines, baseline says 1. The baseline is an in-flux file, so I left it                        |
| `test/learning/`                                            | 44 pass, 0 fail                                                                                                                                           |
| `apps/app/test/{decisions,role-stats}.test.ts`              | 10 pass, 0 fail                                                                                                                                           |
| `test/job-applier/tracker.test.ts`                          | 21 pass, 0 fail. Logs “outcomes were not recorded”, because it loads a fixed list of older migrations                                                     |
| `test/job-applier/{applications,drafts,generation}.test.ts` | 2 fail, **the same 2 on `cbaa0d4`**: they need a Chromium build this machine lacks                                                                        |
| `test/job-applier/company-recovery.test.ts`                 | 4 pass, 1 fail with a 60 s limit, **the same on `cbaa0d4`**: “a lookup that kills the app each time”. With Bun's default 5 s limit a second one times out |
| `test/lib/preview.test.ts`                                  | 8 pass, 1 fail, **the same on `cbaa0d4`**: “without the flag the same routes reach their recorders”                                                       |
| `test/lib/preview-server.test.ts`                           | 2 pass, 1 fail with a 60 s limit, **the same on `cbaa0d4`**: “the same data does start work without the flag”                                             |
| `test/job-applier/sheet-sync.test.ts`                       | 7 pass, 1 fail with a 60 s limit, **the same on `cbaa0d4`**: “an unfinished sync copied into a preview stays stopped”                                     |

`pikku validate`: of its errors, the migration gap and three test imports (`@pikku/core/state`, `@pikku/core/rpc` and a generated file) are mine. The imports copy what the existing provider tests do. The rest are in files I did not touch.

Not run, as told: the whole suite and the résumé editor's existing tests.

In the browser, on the rebased app: adding, switching, editing and forgetting a rule by keyboard with focus kept, a refused quote, the résumé picker, “Shaped by”, the accept count, and the master switch. Before the rebase: reject with a reason by keyboard, accept all, undo, the counts table, and a rule search that failed because no assistant is installed here.

Killed process: `suggest-rules-crash.test.ts` kills the app while it waits. After a restart the question was asked once and the rule stored once.

## Not verified

- **No real assistant answered anything.** Whether rules improve suggestions, whether the writer labels them properly, and whether suggested rules are any good is unknown.
- macOS, the packaged app and the Claude desktop app. The desktop provider was tested with a synthetic worker.
- The preview copy with these changes: the refusal is by tag and was not exercised.
- Recovery ran against synthetic history and an empty folder, never your real data. Run the dry run first.

## Left out, and why

- Leftover headline phrases in the prompts (see the top).
- `provider` and `model` on a run are never filled: the document steps do not know them until they move to the provider layer.
- Whether a suggestion was opened is stored only with a decision.
- Deleting a job's records: the app has no job deletion to attach it to. Add it with that feature.

## Review

One independent reviewer read the plan, the notes and the diff. No way was found to lose or break a save.

| #   | Finding                                                                                                                                | Result                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Suggestions a new run took away still counted as pending                                                                               | Fixed, with a test                                                                                                                                                                               |
| 2   | A learned rule could name an unknown employer at the start of a sentence, in brackets or in lower case; some numbers and titles passed | Fixed, with tests. A name in lower case that appears nowhere in the résumé, edits or tracker can still pass, as can a job title missing from the list. You still read every rule before it works |
| 3   | Filling in an open `[[prompt]]` counted as support                                                                                     | Fixed, with a test                                                                                                                                                                               |
| 4   | A submission confirmed by a receipt recorded no outcome                                                                                | Fixed in `companies.ts`, with a test                                                                                                                                                             |
| 5   | A crash in the instant between the tracker's save and the outcome record loses that outcome                                            | Not fixed. Ticking again records a tick, but a lost submission record stays lost. Only a comparison count is affected, and closing it needs more code in `tracker.ts`                            |
| 6   | Accept and reword within one save was read as a plain accept                                                                           | Fixed, with a test. Accept and undo within 300 ms still leave no row                                                                                                                             |
| 7   | Undone decisions counted towards five résumés                                                                                          | Fixed, with a test                                                                                                                                                                               |
| 8   | A job deletion helper that nothing calls                                                                                               | Removed                                                                                                                                                                                          |
| 9   | A failed “Keep it on” showed nothing, and Edit ignored the busy state                                                                  | Fixed. Not tested                                                                                                                                                                                |
| 10  | Changing a rule while a résumé is being written can show the reviewer other wording, or repeat a question after a crash                | Not fixed. Switching a rule off should take effect at once, and a repeated text question has no outside effect                                                                                   |

One more small gap: a crash within milliseconds of a save can lose that one decision's row. The outcome is still right, because it reads the file the save itself writes.
