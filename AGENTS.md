On install or first launch, run `bun run lead status` in the repository. If unbound, ask “Which agent thread should be designated as the Job Applier Lead?” Follow INBOX-WORKFLOW.md to attach and verify the heartbeat or repair stale delivery.

# Backend rules: Pikku native, always

**Never hand-roll what Pikku provides.** This applies to every agent, builder, subagent and reviewer. If you dispatch another agent, put this section in its brief.

1. **Read the skill before you write code.** The skills are in `node_modules/@pikku/skills/skills/<name>/SKILL.md`. Start with `pikku-build`, then the ones for your change:

   | Work                                           | Skill                                      |
   | ---------------------------------------------- | ------------------------------------------ |
   | Multi-step, scheduled, waiting or retried work | `pikku-workflow`                           |
   | Storing or serving files                       | `pikku-content`                            |
   | Shared services and backends                   | `pikku-services`, `pikku-service-backends` |
   | Database access                                | `pikku-kysely`                             |
   | Routes, schedules, triggers and webhooks       | `pikku-wiring`, `pikku-webhook`            |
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

Test only the files that cover your change. Never test untouched code or the résumé editor. The wider suite runs once, when branches are combined.

# Frontend rules

**Use shared shadcn/ui components for every control. Never hand-roll widgets.**

- Import from `@project/blocks/ui/*`. Extend variants in `packages/blocks/src/ui`. Add missing components from `apps/app` with `npx shadcn@latest add <name>`.
- Use TanStack for routing, data and table behavior. Keep plain markup noninteractive. Use `Button asChild` for links and label icon controls.
- Use theme tokens and flow-relative layout. Edit presets in `packages/theme/themes`. Leave generated CSS untouched.
- Use `m.*()` for UI strings and `asI18n()` for external text.

## Checks before you stop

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
- Keep one fast test each for a workflow's retries, waits, repeated steps and uncertain outside effects.
- Real Chrome runs only with `bun run test:browser` and in the Mac build. Chrome can stall there when the machine is busy, so the Mac build can still fail on it.

### When the test budget fails

`test-budget.json` caps the number of test files and, in CI only, the seconds per file and for all files. Extend an existing test file, share a fixture, fake the wait or the program, or remove a case that another test covers. Raise a cap only with the owner's agreement, and lower it after a cut. `test-timings.json` only tells CI how fast its machine is, so leave it alone.

### Scenarios

- When you add something a person can do from start to end, extend a scenario or add one. [The scenarios README](packages/functions/test/scenarios/README.md) says how. Read the `pikku-scenario` skill first.
- `scenario-budget.json` caps the seconds of each scenario and of each run. CI fails on a slower scenario and on a raised cap. Make the scenario faster instead, and lower the cap after a gain.
- Scenarios are not test files, so they do not count toward the test budget. CI runs all of them on each push.

## Development

- Follow [local setup](README.md#run-locally). Keep Bun’s hoisted linker. After adding a service, regenerate and commit any new SQLite migrations. Restart dev after adding functions.
- Add routes in `apps/app/src/routes`. Parent layouts must render `<Outlet />`. Top navigation lives in `AppShell.tsx` and application steps in `components/layout/nav.tsx`.
- Export function schemas as named constants (PKU489). When renaming a virtual user, update its definition, `pikku.config.json` and scenario references together. Scoped RPCs require explicit role grants.
