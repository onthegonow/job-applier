// Fails when the unit suite grows past test-budget.json: `bun scripts/test-budget.ts <timings.json>`.
// CI runs it on the times Bun wrote for that run. A laptop never does, because its times depend on
// what else is running. The number of test files is checked everywhere, by pikku-native.test.ts.
//
// GitHub's machines differ in speed by more than half, so seconds alone would fail at random. The
// recorded times in test-timings.json say how fast this machine is: half of the files took longer
// than that many times their recorded time, and half took less.
import { readFileSync } from 'node:fs'

export type Budget = { files: number; fileSeconds: number; totalSeconds: number }
type Times = Record<string, number>
const read = (path: string | URL) => JSON.parse(readFileSync(path, 'utf8')) as unknown
export const budget = read(new URL('../test-budget.json', import.meta.url)) as Budget

// A shorter file's time is mostly chance.
const steadyMs = 300
// The slowest machine seen took 1.3 times the recorded times. More than this is not the machine: a
// shared fixture that slows every file would look the same.
const slowest = 1.5
/** How many times slower than the recording this machine was. */
export function slowness(times: Times, recorded: Times) {
  const ratios = Object.entries(recorded)
    .filter(([file, ms]) => ms >= steadyMs && times[file] !== undefined)
    .map(([file, ms]) => times[file] / ms)
    .sort((a, b) => a - b)
  return ratios.length ? Math.min(ratios[Math.floor(ratios.length / 2)], slowest) : 1
}

/** What is over the budget, one line each. Times are in milliseconds, by test file. */
export function overBudget(times: Times, { fileSeconds, totalSeconds }: Budget) {
  const over = Object.entries(times)
    .filter(([, ms]) => ms > fileSeconds * 1000)
    .map(([file, ms]) => `${file} took ${(ms / 1000).toFixed(1)}s, allowed ${fileSeconds}s`)
  const total = Object.values(times).reduce((sum, ms) => sum + ms, 0) / 1000
  if (total > totalSeconds)
    over.push(`All files together took ${total.toFixed(1)}s, allowed ${totalSeconds}s`)
  return over
}

if (import.meta.main) {
  const timings = (path: string | URL) => (read(path) as { files: Times }).files
  const measured = timings(process.argv[2])
  const slower = slowness(measured, timings(new URL('../test-timings.json', import.meta.url)))
  const times = Object.fromEntries(
    Object.entries(measured).map(([file, ms]) => [file, ms / slower]),
  )
  const ranked = Object.entries(times).sort(([, a], [, b]) => b - a)
  const total = ranked.reduce((sum, [, ms]) => sum + ms, 0)
  console.log(`This machine took ${slower.toFixed(2)} times the recorded times. Adjusted for that,`)
  console.log(`${ranked.length} test files took ${(total / 1000).toFixed(1)}s together. Slowest:`)
  for (const [file, ms] of ranked.slice(0, 15)) console.log(`  ${(ms / 1000).toFixed(1)}s  ${file}`)
  const over = overBudget(times, budget)
  // No times at all means the measuring broke, which must not pass for a fast suite.
  if (!ranked.length) over.push('Bun wrote no times')
  if (over.length) {
    console.error(`\nOver the test budget:\n  ${over.join('\n  ')}`)
    console.error('Make the tests faster. See "When the test budget fails" in AGENTS.md.')
    process.exit(1)
  }
}
