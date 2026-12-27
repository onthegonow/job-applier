// Runs the app's text check through the Claude desktop app and prints how it went, never the text.
// The server must be running. Set the same JOB_APPLIER_ROOT, JOB_APPLIER_RUNTIME_DB and
// FRONTEND_URL as it has. Give a run ID to look at an earlier run again.
import { KyselyWorkflowRunService } from '@pikku/kysely'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
// pikku-allow-timer: This script is run by hand and polls between looks at its run.
import { setTimeout as sleep } from 'node:timers/promises'
import { claudeDesktopProvider } from '../packages/functions/src/providers/adapters/claude-desktop.js'
import { assistantAccess } from '../packages/functions/src/providers/task-access.js'

const { JOB_APPLIER_ROOT, JOB_APPLIER_RUNTIME_DB, FRONTEND_URL } = process.env
if (!JOB_APPLIER_ROOT || !JOB_APPLIER_RUNTIME_DB || !FRONTEND_URL)
  throw new Error('Set JOB_APPLIER_ROOT, JOB_APPLIER_RUNTIME_DB and FRONTEND_URL first.')

const kysely = createBunSqliteKysely({ filename: JOB_APPLIER_RUNTIME_DB })
const provider = claudeDesktopProvider({
  kysely: kysely as unknown as Parameters<typeof claudeDesktopProvider>[0]['kysely'],
})
const runs = new KyselyWorkflowRunService(
  kysely as unknown as ConstructorParameters<typeof KyselyWorkflowRunService>[0],
)

async function start(): Promise<string> {
  const { url } = assistantAccess()
  const response = await fetch(`${url}/assistant/check`, {
    method: 'POST',
    headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: provider.id }),
  })
  if (!response.ok) throw new Error(`The server answered ${response.status}.`)
  return ((await response.json()) as { runId: string }).runId
}

const { signal } = new AbortController()
console.log('Before:', await provider.status(signal))
const runId = process.argv[2] ?? (await start())
console.log(`Run ${runId}. Control-C stops only this script; the run goes on.`)
let run = await runs.getRun(runId)
while (run?.status === 'running') {
  await sleep(10_000)
  run = await runs.getRun(runId)
}
console.log('Run:', run?.status, run?.output ?? run?.error)
console.log('After:', await provider.status(signal))
await kysely.destroy()
