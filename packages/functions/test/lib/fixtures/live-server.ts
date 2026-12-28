// The packaged server's start order. Every way out is recorded and refused, except the stand-in
// assistant, a made-up Google Sheet, kept in google.json so that it outlives a killed process, and
// the addresses in replies.json, which get the JSON written there. sent.log has what they were sent.
import childProcess from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
const { spawn } = childProcess
const bun = Reflect.get(globalThis, 'Bun') as { spawn: (...all: unknown[]) => unknown }
const bunSpawn = bun.spawn
/** The stand-in programs this server may start. */
const programs = [
  process.env.JOB_APPLIER_CODEX_BIN,
  ...(JSON.parse(process.env.LIVE_SERVER_PROGRAMS ?? '[]') as string[]),
]
const execFile = childProcess.execFile
await import('./record-outbound.js')
Object.assign(childProcess, {
  spawn: (binary: string, ...rest: unknown[]) => {
    if (!programs.includes(binary)) throw new Error('recorded ' + binary)
    return (spawn as (...all: unknown[]) => unknown)(binary, ...rest)
  },
  execFile: Object.assign(
    (binary: string, ...rest: unknown[]) => {
      if (!programs.includes(binary)) throw new Error('recorded ' + binary)
      return (execFile as (...all: unknown[]) => unknown)(binary, ...rest)
    },
    {
      // `promisify` finds the version that gives both outputs here.
      [promisify.custom]: async (binary: string, ...rest: [string[], object]) => {
        if (!programs.includes(binary)) throw new Error('recorded ' + binary)
        return promisify(execFile)(binary, ...rest)
      },
    },
  ),
})
// Bun runs child_process through its own spawn.
Object.assign(bun, {
  spawn: (command: string[] | { cmd: string[] }, ...rest: unknown[]) => {
    const [binary] = Array.isArray(command) ? command : command.cmd
    if (!programs.includes(binary)) throw new Error('recorded ' + binary)
    return bunSpawn(command, ...rest)
  },
})
syncBuiltinESMExports()

globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const replies = existsSync('replies.json')
      ? (JSON.parse(readFileSync('replies.json', 'utf8')) as Record<string, unknown>)
      : {}
    if (url.href in replies) {
      const { method = 'GET', body } = init ?? {}
      appendFileSync('sent.log', JSON.stringify({ url: url.href, method, body }) + '\n')
      return Response.json(replies[url.href])
    }
    if (url.host !== 'sheets.googleapis.com') throw new Error('recorded ' + url.host)
    const path = decodeURIComponent(url.pathname)
    const sheet = JSON.parse(readFileSync('google.json', 'utf8')) as Record<string, unknown[][]>
    if (init?.method !== 'POST')
      return Response.json({ values: sheet[/'(.+)'!/.exec(path)![1]] ?? [] })
    for (const { range, values } of JSON.parse(init.body as string).data) {
      const [, tab, row] = /'(.+)'!A(\d+)/.exec(range)!
      sheet[tab][Number(row) - 1] = values[0]
    }
    writeFileSync('google.json', JSON.stringify(sheet))
    appendFileSync('writes.log', 'write\n')
    // Google has the rows, but this process may never hear back.
    if (existsSync('hang')) await new Promise(() => {})
    return Response.json({})
  },
  { preconnect: () => undefined },
)
// Pikku's in-memory queue holds each job back for 100 to 300 ms, as a real backend might. Nothing
// here is about that wait, so a job that asks for none starts at once.
const { InMemoryQueueService } = await import('@pikku/core/services/in-memory-queue')
const add = InMemoryQueueService.prototype.add
InMemoryQueueService.prototype.add = function (name, data, options) {
  return add.call(this, name, data, { ...options, delay: options?.delay ?? 1 })
}
// `bun run flows` has no time for the pauses of a workflow, and starts each schedule itself. A wait
// that looks again and again still looks as often as it would, only sooner.
const longestPause = Number(process.env.LIVE_SERVER_PAUSE_MS)
if (longestPause) {
  const { InMemorySchedulerService } = await import('@pikku/schedule')
  const { parseDurationString } = await import('@pikku/core/utils')
  const { withoutRetryDelays } = await import('./quick-retries.js')
  globalThis.setTimeout = withoutRetryDelays(globalThis.setTimeout)
  const scheduler = InMemorySchedulerService.prototype
  const schedule = Reflect.get(scheduler, 'scheduleRPC') as typeof scheduler.scheduleRPC
  scheduler.scheduleRPC = function (delay, ...rest) {
    const ms = typeof delay === 'string' ? parseDurationString(delay) : delay
    return schedule.call(this, Math.min(ms, longestPause), ...rest)
  }
  scheduler.start = async () => {}
}
await import('./preview-server.js')

const { runScheduledTask } = await import('@pikku/core/scheduler')
process.on('SIGUSR2', () => {
  for (const name of ['monitorOutreach', 'startSavedRequests', 'resumeCatalogSync'])
    void runScheduledTask({ name })
})
// Whoever started this server names a schedule on a line, and takes the server along when it ends.
createInterface({ input: process.stdin })
  .on('line', (name) => {
    void runScheduledTask({ name }).then(
      () => process.stdout.write(`RAN ${name} ok\n`),
      (error: unknown) => process.stdout.write(`RAN ${name} ${String(error).split('\n')[0]}\n`),
    )
  })
  .on('close', () => process.exit(0))
