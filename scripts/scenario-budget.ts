// `bun scripts/verify.ts --scenario-budget <earlier scenario-budget.json>` fails when the last
// `bun run scenarios` took longer than scenario-budget.json allows, or when that file allows more
// than the earlier one did. The times are the ones Pikku recorded for the run.
// CI runs it. A laptop's times depend on what else is running.
import budget from '../scenario-budget.json'
import { overBudget } from './test-budget.ts'

/** `totalSeconds` is for each start of the server, by the tag of the scenarios that run on it. */
type Budget = { totalSeconds: Record<string, number>; scenarios: Record<string, number> }
type Run = {
  status: string
  selection: { tags?: string[] }
  startedAt: string
  finishedAt?: string
  results: { scenarioName: string; durationMs: number }[]
}

/** What is over the budget, one line each. */
export function overScenarioBudget(run: Run, caps: Budget) {
  const { results, selection, startedAt, finishedAt } = run
  const over = results.flatMap(({ scenarioName: name, durationMs }) =>
    name in caps.scenarios
      ? overBudget({ [name]: durationMs }, durationMs / 1000, {
          files: 1,
          fileSeconds: caps.scenarios[name],
          totalSeconds: Infinity,
        })
      : [`${name} has no budget in scenario-budget.json`],
  )
  const tag = selection.tags?.[0] ?? ''
  const total = (Date.parse(finishedAt ?? '') - Date.parse(startedAt)) / 1000
  // An unfinished run has no time, which must not pass for a fast one.
  if (!(total <= caps.totalSeconds[tag]))
    over.push(
      `All “${tag}” scenarios took ${total.toFixed(1)}s, allowed ${caps.totalSeconds[tag]}s`,
    )
  return over
}

/** Where the budget allows more than an earlier one did. A new scenario may add its own time. */
export const raised = (now: Budget, before: Budget) =>
  (['totalSeconds', 'scenarios'] as const).flatMap((part) =>
    Object.entries(now[part])
      .filter(([name, seconds]) => seconds > (before[part][name] ?? Infinity))
      .map(([name, seconds]) => `${name} was raised from ${before[part][name]}s to ${seconds}s`),
  )

/** Prints the times of the last run and what is over the budget. `before` is the earlier budget. */
export async function withinScenarioBudget(before: Budget) {
  const files = [...new Bun.Glob('packages/functions/.pikku/scenario-runs/*/run.json').scanSync()]
  const runs = (await Promise.all(files.map((file) => Bun.file(file).json()))) as Run[]
  const last = runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
  // No run at all means the measuring broke, which must not pass for a fast one.
  if (!last) throw new Error('Run `bun run scenarios` first.')
  for (const { scenarioName, durationMs } of last.results)
    console.log(`${(durationMs / 1000).toFixed(1)}s  ${scenarioName}`)
  const over = [...overScenarioBudget(last, budget), ...raised(budget, before)]
  if (over.length) console.error(`Over the scenario budget:\n  ${over.join('\n  ')}`)
  return !over.length
}
