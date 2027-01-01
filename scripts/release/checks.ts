// Whether CI and Checks, which GitHub runs on every push to main, passed for exactly one commit.
import { run as call } from './build.ts'

export type CheckRun = {
  id: number
  path: string
  event: string
  head_sha: string
  status: string
  conclusion: string | null
  html_url: string
}

/** Lint, format, types, unit tests and scenarios are in the first, and Pikku's own checks in the second. */
const needed = { CI: '.github/workflows/ci.yml', Checks: '.github/workflows/checks.yml' }

/** The checks of `commit` that still run. Throws when one failed or never ran. */
export function unfinished(runs: CheckRun[], commit: string) {
  return Object.entries(needed).flatMap(([name, path]) => {
    // A pull request's run has the same commit but tests it merged with main, so it proves nothing.
    const [last] = runs
      .filter((run) => run.path === path && run.event === 'push' && run.head_sha === commit)
      .sort((a, b) => b.id - a.id)
    const short = commit.slice(0, 7)
    if (!last)
      throw new Error(`${name} never ran for ${short}. Only a commit pushed to main can be built.`)
    if (last.status !== 'completed') return [name]
    if (last.conclusion !== 'success')
      throw new Error(`${name} ended with “${last.conclusion}” for ${short}: ${last.html_url}`)
    return []
  })
}

/** Ends when every check passed, and throws when one did not within the wait. */
export async function confirm(
  commit: string,
  list: () => Promise<CheckRun[]>,
  { tries = 30, seconds = 10 } = {},
) {
  for (let left = tries; ; left--) {
    const running = unfinished(await list(), commit)
    if (!running.length) return
    if (left <= 1)
      throw new Error(
        `${running.join(' and ')} still ran for ${commit.slice(0, 7)} after ${Math.round((tries * seconds) / 60)} minutes. Start the build again when the checks have passed.`,
      )
    console.log(`Waiting for ${running.join(' and ')}`)
    await Bun.sleep(seconds * 1000)
  }
}

/** The runs GitHub has for `commit`, asked with the sign-in of this Mac. */
export function checksHere(commit: string) {
  const path = `repos/{owner}/{repo}/actions/runs?head_sha=${commit}&per_page=100`
  const answer = JSON.parse(call('gh', ['api', path])) as { workflow_runs: CheckRun[] }
  return Promise.resolve(answer.workflow_runs)
}
