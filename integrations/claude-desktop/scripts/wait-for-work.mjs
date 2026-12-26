// Waits beside the chosen thread and exits 2 when tasks wait, which wakes it. The server
// holds each request, so an idle thread costs no model use. Any other end is a quiet 0.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { call, chosenThread, localFile } from './job-applier.mjs'

const started = Date.now()
const holdMs = 8000 // The packaged server drops a request that is silent for 10 seconds.
const marginMs = 60_000
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function wait() {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const { hook_event_name: event, session_id: session, agent_id: agent } = input
  const chosen = () => Boolean(session) && session === chosenThread()
  if (agent || !chosen()) return 0

  // hooks.json is the only place that sets the timeout.
  const { hooks } = JSON.parse(
    readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8'),
  )
  const end = started + hooks[event][0].hooks[0].timeout * 1000 - marginMs

  // The newest waiter owns the file and an older one leaves when it sees that. The newest has
  // the most time left, and a file left by a crash blocks nobody.
  const id = randomUUID()
  const lock = localFile('assistant', `waiter-${session}`)
  mkdirSync(localFile('assistant'), { recursive: true, mode: 0o700 })
  writeFileSync(lock, id, { mode: 0o600 })
  const parent = process.ppid
  const current = () =>
    readFileSync(lock, 'utf8') === id && process.ppid === parent && chosen() && Date.now() < end

  let repeat = event === 'SessionStart'
  let pause = 1000
  while (current()) {
    const asked = Date.now()
    try {
      const waitMs = Math.max(0, Math.min(holdMs, end - asked))
      const { waiting } = await call('wait', { repeat, waitMs }, waitMs + 10_000)
      if (waiting) {
        const tasks = waiting === 1 ? '1 task is' : `${waiting} tasks are`
        console.error(
          `Job Applier: ${tasks} waiting. Use the run-tasks skill. This is not an error.`,
        )
        return 2
      }
      repeat = false
      pause = 1000
      // Never spin if a server answers without holding the request.
      if (Date.now() - asked < 1000) await sleep(1000)
    } catch {
      await sleep(Math.max(0, Math.min(pause, end - Date.now())))
      pause = Math.min(pause * 2, 60_000)
    }
  }
  return 0
}

process.exit(await wait().catch(() => 0))
