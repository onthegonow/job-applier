On install or first launch, run `bun run lead status` in the repository. If unbound, ask “Which agent thread should be designated as the Job Applier Lead?” Follow INBOX-WORKFLOW.md to attach and verify the heartbeat or repair stale delivery.

# Build rules

These apply to every agent, builder, subagent and reviewer.

## Before you write code

1. **Read this file in the worktree you will change.** Another checkout can hold an older copy.
2. **Read the `pikku-build` skill**, in `node_modules/@pikku/skills/skills/pikku-build/SKILL.md`, and the reference it names for your kind of work. For most changes that is `references/feature.md`. Then read the skills for your change, in the table below.
3. **Look at what exists.** `pikku meta context` prints the map of this app and `pikku meta grep <terms>` finds a name in it. Read the nearest example and extend it before you add a file.
4. **Work in your own worktree and branch**, made from `origin/main`. In a new worktree run `bun install`, `bunx --bun pikku all` and `bun run build` once. The commands here are written `pikku …`: run them as `bunx --bun pikku …`.

### When you dispatch another agent

An agent knows only its brief. Give it:

- the full path of its worktree, and the instruction to read `AGENTS.md` there first, then `pikku-build`
- the goal, what done looks like, and what is already decided or ruled out
- the files it owns. Two agents never edit the same files at the same time.
- that it loads its work into the owner's dev app once its local checks pass, and then merges it, as *Hand over* says
- which checks to run, and what to report: the skills it read, the checks with their results, the reason for each new file, anything that is not Pikku native and why, and what it did not check

## Where code goes

Code is sorted by what it does, in the folders Pikku uses. In `packages/functions/src`:

| What | Where |
| --- | --- |
| A function: input, permission, the call, output | `functions/<area>/<name>.function.ts` |
| Its route, schedule, command or workflow | `wirings/<name>.http.ts`, `.cron.ts`, `.cli.ts`, `.workflow.ts` |
| Schemas | `<name>.schemas.ts` beside the logic they describe, or `schemas/<area>/` |
| The logic and queries of one area | that area's folder: `interviews`, `learning`, `mail`, `providers`, or `job-applier` for the rest |
| A shared service | `services/`, created in `services.ts` |
| Middleware | `middleware/<name>.middleware.ts` |
| Variables, flags, virtual users | `definitions/` |
| Small helpers that several areas use | `lib/` |

Elsewhere:

- **Pages:** `apps/app/src/pages`, with one route file each in `routes`. Shared parts go in `components`, page logic in `lib`, controls in `packages/blocks/src/ui`, and email templates in `packages/emails/src`.
- **The Mac window:** `apps/app/src-tauri/src`. It only opens windows, menus and notifications and starts the server. App logic stays in Pikku.
- **Database:** the next numbered file in `db/sqlite`. Never edit a migration that is on `main`.
- **Commands for developers:** `scripts/`. No app logic.

No function outside `functions/`, no wiring outside `wirings/`, and no new top-level folder or package without the owner's agreement. `job-applier/` is already large: give a new area a folder of its own. Never edit generated files (`.pikku/`, `*.gen.*`, `scaffold/`). Change the source and generate again. Delete what your change replaces: there is no backwards compatibility to keep.

## Pikku native, always

**Never hand-roll what Pikku provides.**

1. **Read the skill for your change:**

   | Work                                           | Skill                                      |
   | ---------------------------------------------- | ------------------------------------------ |
   | Multi-step, scheduled, waiting or retried work | `pikku-workflow`                           |
   | Storing or serving files                       | `pikku-content`                            |
   | Shared services and backends                   | `pikku-services`, `pikku-service-backends` |
   | Database access                                | `pikku-kysely`                             |
   | Routes, schedules, triggers and webhooks       | `pikku-wiring`, `pikku-webhook`            |
   | Scenarios                                      | `pikku-scenario`                           |
   | The Mac app                                    | `pikku-build`, `references/native-app.md`  |
   | Debugging a failure                            | `pikku-incidents`                          |
   | Reviewing any change                           | `pikku-review`                             |

2. **Check calls with `pikku doc <name>`** and compiled steps with `pikku meta workflows get <name>`. Don't guess an API.
3. **Pikku's workflow run owns progress, retries and crash recovery.** No private queues, status machines, leases, retry loops, `setInterval` polling, background promises or recovery schedules. A schedule only starts a workflow.
4. **Wait with `workflow.waitFor`, `workflow.sleep` or `workflow.approval`.** Never hold a step open.
5. **Write `retries` on every step.** Left out, it means 5, and a step cut off by a crash runs again. Use `retries: 0` for every outside effect: a crash then fails the step and the run, and no later step runs. A workflow `catch` sees ordinary errors only, never a crash. Settle the row in the `catch`, then throw, so the failure shows in run history. For crashes, have a schedule or startup check start a follow-up run whose first step settles rows held by a run that has ended or no longer exists. Test this by killing the process. Never return an error as success.
6. **Give every effect a stable key** from the workflow's own data, and claim work by run ID, so a repeated step recognises its own claim. Pikku can't recover work that was saved but never started: get its run from `nextRun` (`packages/functions/src/lib/start-once.ts`) after the commit, never inside a transaction, and start it in the handler with the workflow's literal name. A message, form entry or other outside effect that can't be checked is never repeated: it ends as uncertain.
7. **App-owned files go through the `content` service** in a declared bucket, with the key on the row. App state belongs in the database, not JSON files. Files a person opens or edits in their own folders stay ordinary files.
8. **If Pikku can't do it, stop and say so** with the command you ran and what it returned. Don't build a substitute.

`scripts/pikku-native.test.ts` fails when new hand-rolled timers, leases or file writes appear. Never raise its baseline; lower it as you remove old ones.

## Keep hot reload working

The owner uses the app from a running dev server while you work. `bun run dev:live` serves their real data at port 7204, in a browser and in the Job Applier Dev window. [Run locally](README.md#work-on-the-app-with-hot-reload) says how long each kind of change takes to appear.

- **Never start, stop or restart `dev:live`.** Only the owner's main thread does. `bun run dev:deploy` is the one way to bring your work to it. Stay off ports 7104, 7204 and 7205.
- **Load your branch as soon as your local checks pass**, before GitHub and the merge: commit, then run `bun run dev:deploy` in your own worktree. It puts your branch on the newest `main`, beside the branches that others have loaded, and hot-reloads. Run it again after each further commit. When a branch is on `main`, the next deploy takes it out by itself.
- **It refuses rather than breaks something.** It names the branch that conflicts with yours: rebase, or settle it with that branch's builder. Never take out another builder's branch with `--unload`. If your code does not start, the older code comes back.
- **A migration that was loaded is applied to the owner's real data.** From then on its file is frozen, name and content, though it is not on `main` yet. Correct it with a new migration, and merge that file as it is. Older code cannot run on that data, so there is no way back from it: test a migration on `dev:copy` first. `dev:live` makes the safety copy itself, only before a migration and at the first start of a day.
- **Try your change with `bun run dev:copy`** in your own worktree, and stop it when you are done. It is a private copy where nothing is sent.
- **Every change must arrive through hot reload.** No step that a person has to do by hand after a save. Pages never restart anything. After a change to functions, open pages load again in full, and lose text in a field that does not report unsaved changes with `usePendingEdit`. Functions, `pikku.config.json` and migrations restart only the API server. Only a dependency restarts the page server too: say so in the pull request.
- **A restart can come at any moment, and the work it cuts off must go on by itself.** Deploys never wait for running steps. A step that only asks an assistant for text gets `retries: 10, retryDelay: '1s'` and a place in `asksForText` in `retries.test.ts`. A new workflow without outside effects also belongs in `lib/lost-runs.ts` and `lost-runs.function.ts`. Show `goesOnByItself` runs as working, never as failed. Outside effects are still never repeated.
- Keep state in the database or the workflow run, never in memory, and let a page reload without losing what the person typed.
- Don't add a watcher or a second way to reload. Pages use Vite, functions use `scripts/dev-data.ts`.
- A change in `apps/app/src-tauri` needs a new build of the window. Put nothing there that could live in a page or a function.

## Protect the owner's data and accounts

- This repository is public. Never commit a real name, address, résumé, email, transcript or profile, or a key.
- Never open, copy or change `~/Library/Application Support/Job Applier`. Tests use a fresh temporary folder.
- Nothing you build or test sends a message, fills a real form, submits, connects or changes a calendar event. Never approve anything for the owner.
- **Never show a test window of Job Applier Dev: the owner has the real one open.** Use a debug build with a name and identifier of its own and `JOB_APPLIER_TEST_WINDOW=hidden`; `drive.rs` says what is in the window. Any copy on another port is titled “Test copy”. Quit it right after use.
- Other visible test windows open on the second display without taking the focus: `JOB_APPLIER_TEST_WINDOW=x,y`. Quit them right after use too.

## Frontend rules

**Use shared shadcn/ui components for every control. Never hand-roll widgets.**

- Import from `@project/blocks/ui/*`. Extend variants in `packages/blocks/src/ui`. Add missing components from `apps/app` with `npx shadcn@latest add <name>`.
- Use TanStack for routing, data and table behavior. Keep plain markup noninteractive. Use `Button asChild` for links and label icon controls.
- Use theme tokens and flow-relative layout. Edit presets in `packages/theme/themes`. Leave generated CSS untouched.
- Use `m.*()` for UI strings and `asI18n()` for external text.
- **Inputs save by themselves**, on each choice and when a person leaves a text field. Work that follows from a change waits in its workflow (`workflow.sleep`) until everything it needs is there and the changes have settled, then runs once with the newest values. Anything that leaves the Mac still needs the person's explicit go.
- **A choice about how something is shown is made once and holds everywhere**, for every job and after a restart. Keep it with `useView` (`apps/app/src/lib/views.ts`) under a name in `views.schemas.ts` that says the view, never the job. What a link opens is shown and not saved.

## Checks before you stop

Test only what covers your change. Never test untouched code or the résumé editor, and never run the full suite on this Mac: GitHub does. Wording, images and styling need no new test.

Run these and fix failures and missing translations:

- `bun run verify`: generates, builds, type-checks, lints, checks formatting and runs only the tests your change affects. `--list` shows its choices. Never run it inside the `heavy` lock.
- `bun run scenarios`: runs whole flows of the app as Pikku scenarios, on made-up data in a temporary folder, with a stand-in assistant. `bun run scenarios --flows <name>Scenario` runs one. It starts the server with a flag that Pikku calls internal (pikkujs/pikku#3000). If that breaks, `bun run scenarios:spawn` is the public way.
- `pikku i18n list`
- `pikku validate`

Never bypass lint or the [control audit](apps/app/test/controls.test.mjs). Verify changed interactions, keyboard access and focus in the app.

### Tests

- Extend an existing scenario before adding one, and keep one scenario per flow. Plain logic gets a plain unit test, without a server.
- Load data from `packages/functions/test/lib/fixtures`. `const db = await workspace(t)` gives a filled tracker in milliseconds. The files in `fixtures/areas/` export its records and the assistant's canned answers.
- To add a fixture, put the rows or answers in the file of their area and call them from its `seed…` function. `workspace.ts` rebuilds its copy by itself.
- Invent every name, address and text. `scripts/pikku-native.test.ts` refuses email addresses and links that are not made up, but it cannot recognise a real name or a copied text.
- A new test file must stay under 3 seconds.
- Test files share a process, so the app is loaded once for many of them. Folders, settings and the working folder are put back after each file. Anything else a test replaces, such as `setProviderForTests`, it puts back itself in `t.after`.
- Keep one fast test each for a workflow's retries, waits, repeated steps and uncertain outside effects.
- Real Chrome runs only with `bun run test:browser` and in the Mac build. Chrome can stall there when the machine is busy, so the Mac build can still fail on it.

### When the test budget fails

`test-budget.json` caps the number of test files and, in CI only, the seconds per file and of the whole run from start to end, adjusted for the speed of GitHub's machine. Extend an existing test file, share a fixture, fake the wait or the program, or remove a case that another test covers. Raise a cap only with the owner's agreement, and lower it after a cut. `test-timings.json` only tells CI how fast its machine is, so leave it alone.

### Scenarios

- When you add something a person can do from start to end, extend a scenario or add one. [The scenarios README](packages/functions/test/scenarios/README.md) says how. Read the `pikku-scenario` skill first.
- `scenario-budget.json` caps the seconds of each scenario and of each run. CI fails on a slower scenario and on a raised cap. Make the scenario faster instead, and lower the cap after a gain.
- **Leave the scenarios faster and tidier than you found them.** Each time you write one, look at the flow around it: merge steps that overlap, share a `given`, move rows to `flows/seeds.ts`, and remove what another scenario already proves. `totalSeconds` never goes up, so a new scenario has to fit in the time that is there.
- Use only `bun run scenarios`, never a server or a browser script of your own. Scenarios run on fixtures, never on live data or a real assistant.
- Scenarios are not test files, so they do not count toward the test budget. CI runs all of them on each push.

### Hand over

- **When your local checks pass, load your branch into the owner's dev app**, migrations included: `bun run dev:deploy` in your worktree. Check that the page at 7204 and `/api/auth/ok` answer, and look at what it printed.
- Then open a pull request with what changed, the checks you ran with their results, and what you did not check. **Merge your own work.** Read your whole diff against these rules, then merge into `main` as soon as your local checks pass: `bun run verify`, and the scenarios your change touches. Don't wait for GitHub, which runs after the merge. Keep the history linear: if `main` has moved, rebase and run `bun run verify` again. Look at GitHub's result on `main`. If your change turned it red, fix that at once with a follow-up. Never force-push `main`. A release still needs every GitHub check to pass on its exact commit.
- After the merge the dev app takes `main` in by itself within a minute, and your branch leaves it. Check that it did: `git -C ../ja-live log -1` names the `main` commit it is on. It waits while the owner has unsaved changes or a step runs. If `main` has a new migration or dependency that is not in the dev app yet, run `bun run dev:deploy` once more.
- Report a failure as a failure. Never raise a budget or a baseline, skip a test or silence lint to get a pass.
- Fix the cause, not the symptom. If the cause is outside your task, report it.

## Development

- Follow [local setup](README.md#run-locally). Keep Bun’s hoisted linker. After adding a service, regenerate and commit any new SQLite migrations.
- Add routes in `apps/app/src/routes`. Parent layouts must render `<Outlet />`. Top navigation lives in `AppShell.tsx` and application steps in `components/layout/nav.tsx`.
- Export function schemas as named constants (PKU489). When renaming a virtual user, update its definition, `pikku.config.json` and scenario references together. Scoped RPCs require explicit role grants.
