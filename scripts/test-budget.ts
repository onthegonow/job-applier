// Fails when the unit suite grows past test-budget.json: `bun scripts/verify.ts --budget
// <timings.json> <seconds>`.
// CI runs it on the times Bun wrote for that run, and on the seconds the whole run took from start to
// end. Files run side by side, so that is far less than their times added up. A laptop never does,
// because its times depend on what else is running. The number of test files is checked everywhere,
// by pikku-native.test.ts.
//
// GitHub's machines differ in speed by more than half, so seconds alone would fail at random. The
// recorded times in test-timings.json say how fast this machine is: half of the files took longer
// than that many times their recorded time, and half took less.
import caps from '../test-budget.json'
import recording from '../test-timings.json'

export type Budget = { files: number; fileSeconds: number; totalSeconds: number }
type Times = Record<string, number>
export const budget: Budget = caps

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

/**
 * What is over the budget, one line each. Times are in milliseconds, by test file. `seconds` is how
 * long the whole run took.
 */
export function overBudget(times: Times, seconds: number, { fileSeconds, totalSeconds }: Budget) {
  const over = Object.entries(times)
    .filter(([, ms]) => ms > fileSeconds * 1000)
    .map(([file, ms]) => `${file} took ${(ms / 1000).toFixed(1)}s, allowed ${fileSeconds}s`)
  // No time at all means the measuring broke, which must not pass for a fast suite.
  if (!Object.keys(times).length) over.push('Bun wrote no times')
  if (!(seconds > 0)) over.push('The time of the whole run was not measured')
  if (seconds > totalSeconds)
    over.push(`The whole run took ${seconds.toFixed(1)}s, allowed ${totalSeconds}s`)
  return over
}

/** Prints the times and what is over the budget. Returns whether the suite is within it. */
export function withinBudget(measured: Times, seconds: number) {
  const slower = slowness(measured, recording.files)
  const times = Object.fromEntries(
    Object.entries(measured).map(([file, ms]) => [file, ms / slower]),
  )
  const ranked = Object.entries(times).sort(([, a], [, b]) => b - a)
  console.log(`This machine took ${slower.toFixed(2)} times the recorded times. Adjusted for that,`)
  console.log(
    `${ranked.length} test files took ${(seconds / slower).toFixed(1)}s from start to end (${seconds}s here). Slowest:`,
  )
  for (const [file, ms] of ranked.slice(0, 15)) console.log(`  ${(ms / 1000).toFixed(1)}s  ${file}`)
  const over = overBudget(times, seconds / slower, budget)
  if (!over.length) return true
  console.error(`\nOver the test budget:\n  ${over.join('\n  ')}`)
  console.error('Make the tests faster. See "When the test budget fails" in AGENTS.md.')
  return false
}
