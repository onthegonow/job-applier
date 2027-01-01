// Waits beside the chosen thread and exits 2 when tasks wait, which wakes it. The server
// holds each request, so an idle thread costs no model use. A waiter cannot outlive its hook's
// timeout, and only the end of a turn starts the next one. So the chosen thread's waiter also
// exits 2 when its time is up: that short turn starts a new waiter, and the thread never stops
// listening. Any other end is a quiet 0.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { inChat, localFile } from './job-applier.mjs'
import { current as currentCode } from './live.mjs'

const started = Date.now()
const holdMs = 8000 // The packaged server drops a request that is silent for 10 seconds.
const marginMs = 60_000
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function wait({ hook_event_name: event, session_id: session, agent_id: agent }) {
  if (agent || !session) return 0

  // hooks.json is the only place that sets the timeout.
  const { hooks } = JSON.parse(
    readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8'),
  )
  const end = started + hooks[event][0].hooks[0].timeout * 1000 - marginMs

  // The newest waiter owns the file and an older one leaves when it sees that. The newest has
  // the most time left, and a file left by a crash blocks nobody.
  const id = randomUUID()
  const lock = localFile('assistant', `waiter-${session}`)
  const parent = process.ppid
  const over = () => process.ppid !== parent || Date.now() >= end
  const take = () => {
    mkdirSync(localFile('assistant'), { recursive: true, mode: 0o700 })
    writeFileSync(lock, id, { mode: 0o600 })
  }
  // Only the app knows the main thread. While it is closed, a thread that waited before waits
  // again and any other leaves, so an ordinary chat never keeps a program running.
  let mine = existsSync(lock)
  if (mine) take()
  const current = () => !over() && (!mine || readFileSync(lock, 'utf8') === id)

  let repeat = event === 'SessionStart'
  let pause = 1000
  // Whether the app's last answer said that this is the main thread.
  let chosenNow = false
  while (current()) {
    const asked = Date.now()
    try {
      const waitMs = Math.max(0, Math.min(holdMs, end - asked))
      // Looked up each time, because an idle thread's waiter can outlast an update of the app.
      const { code } = await currentCode()
      const { chosen, waiting, notice } = await code.inChat([session], () =>
        code.call('wait', { session, repeat, waitMs }, waitMs + 10_000),
      )
      if (!chosen) return 0
      if (!mine) take()
      mine = chosenNow = true
      if (waiting) {
        // The number counts the notice as one more, for plugins that do not know it.
        const count = waiting - (notice ? 1 : 0)
        const tasks = count === 1 ? '1 task is' : `${count} tasks are`
        if (count)
          console.error(
            `Job Applier: ${tasks} waiting. Use the run-tasks skill. This is not an error.`,
          )
        if (notice) console.error(`Job Applier, not an error: ${notice}`)
        return 2
      }
      repeat = false
      pause = 1000
      // Never spin if a server answers without holding the request.
      if (Date.now() - asked < 1000) await sleep(1000)
    } catch {
      chosenNow = false
      if (!mine) return 0
      await sleep(Math.max(0, Math.min(pause, end - Date.now())))
      pause = Math.min(pause * 2, 60_000)
    }
  }
  // Out of time, still the newest waiter of the main thread, and the app is there to ask.
  if (chosenNow && process.ppid === parent && readFileSync(lock, 'utf8') === id) {
    console.error(
      `Job Applier: still listening. Nothing waits. End this turn without a reply. This is not an error.`,
    )
    return 2
  }
  return 0
}

async function start() {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  return inChat([input.session_id], () => wait(input))
}

process.exit(await start().catch(() => 0))
