# Scenarios

Each scenario is one thing a person gets done, from the first click to the end state. Pikku runs them against the real app. Only the assistant, the network and the data are made up.

```bash
bun run scenarios                              # all of them
bun run scenarios --flows formFillScenario     # one
bun run scenarios:empty                        # those on an app nobody has set up
bun run scenarios:spawn                        # all of them, started the public Pikku way
```

`scripts/scenarios.ts` runs `pikku all` once, and again after any change to the code or to what Pikku generated. Each kind of data then gets a new server that starts from that output, with `pikku dev --serve-only`. Pikku calls that flag internal. It is used because `--spawn` generates again at every start (pikkujs/pikku#3000). If Pikku changes the flag, the run fails and says so. Then use `scenarios:spawn` until the script is fixed.

## Add one

1. `test/scenarios/<name>.scenario.ts`: the story, in `given`, `when` and `then`, tagged `filled` or `empty`. It holds no logic.
2. `test/steps/<name>.step.ts`: what each step does and checks. `page(scenarioStep)` makes the calls of the app's pages, `plugin()` those of the assistant's plugin, and `eventually` waits for the app.
3. `test/features/applications.feature.ts`: add it to the list. The scenarios share one server and run in that order, so choose the place where it finds what it needs. It must also pass alone.
4. `scenario-budget.json`: its seconds, about twice what it takes in CI.

The virtual user `visitor` is the person. `assistant` stands in for Claude: the step `answersTasks` does exactly the tasks you name, in that order, and `hasNothingToDo` proves that none is left. The answers are in `test/lib/fixtures/flows/answers.ts`, by name.

- Rows that must exist before go in `flows/seeds.ts`, which is written before the server starts. Never write to the database during a run: the app does not expect a second writer. A `given` step may write files.
- `runsSchedule` runs one of the app's schedules. Pikku's own `scenario.runScheduledTask` runs it outside the app, without a database.
- Never wait a fixed time. Use `eventually`.

## Limits

`scenario-budget.json` may only get tighter. CI compares it with the version before your change, and with the times Pikku recorded.

## What keeps it safe

`flows/made-up-data.ts` gives Pikku and the app a temporary folder and none of your settings, and removes the folder afterwards. The next run removes what a killed one left. `flows/host.ts` refuses the network, other programs, the ports of a real app and every folder that is not temporary. Schedules never start by themselves.
