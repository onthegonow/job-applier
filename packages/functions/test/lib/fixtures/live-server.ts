// The packaged server's start order. Every way out is recorded and refused, except the stand-in
// assistant and a made-up Google Sheet, kept in google.json so that it outlives a killed process.
import childProcess from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const { spawn } = childProcess
const bun = Reflect.get(globalThis, 'Bun') as { spawn: (...all: unknown[]) => unknown }
const bunSpawn = bun.spawn
const assistant = process.env.JOB_APPLIER_CODEX_BIN
await import('./record-outbound.js')
Object.assign(childProcess, {
  spawn: (binary: string, ...rest: unknown[]) => {
    if (binary !== assistant) throw new Error('recorded ' + binary)
    return (spawn as (...all: unknown[]) => unknown)(binary, ...rest)
  },
})
// Bun runs child_process through its own spawn.
Object.assign(bun, {
  spawn: (command: string[] | { cmd: string[] }, ...rest: unknown[]) => {
    const [binary] = Array.isArray(command) ? command : command.cmd
    if (binary !== assistant) throw new Error('recorded ' + binary)
    return bunSpawn(command, ...rest)
  },
})
syncBuiltinESMExports()

globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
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
await import('./preview-server.js')

const { runScheduledTask } = await import('@pikku/core/scheduler')
process.on('SIGUSR2', () => {
  for (const name of ['monitorOutreach', 'startSavedRequests', 'resumeCatalogSync'])
    void runScheduledTask({ name })
})
