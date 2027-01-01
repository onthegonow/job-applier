// Replaces every way out of the Mac with a recorder. Import it before anything else.
import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import workers from 'node:worker_threads'

export const calls: string[] = []
const reached = (name: string) => {
  calls.push(name)
  process.stderr.write('OUTBOUND ' + name + '\n')
  throw Object.assign(new Error('recorded ' + name), { recorded: true })
}
const processes = childProcess as unknown as Record<string, unknown>
const bun = Reflect.get(globalThis, 'Bun') as { dns: object }
const recorder = (name: string) =>
  function record() {
    reached(name)
  }

/** Puts the recorders in place, also over the refusals that a preview has left behind. */
export function recordOutbound() {
  for (const name of ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'])
    processes[name] = () => reached('child_process.' + name)
  for (const name of ['lookup', 'prefetch']) Object.assign(bun.dns, { [name]: recorder('Bun.dns') })
  Object.assign(bun, {
    SQL: recorder('Bun.SQL'),
    postgres: recorder('Bun.postgres'),
    sql: recorder('Bun.sql'),
    RedisClient: recorder('Bun.RedisClient'),
    redis: { get: recorder('Bun.redis') },
    S3Client: recorder('Bun.S3Client'),
    s3: { file: recorder('Bun.s3') },
    FetchSession: recorder('Bun.FetchSession'),
    cron: recorder('Bun.cron'),
    openInEditor: recorder('Bun.openInEditor'),

    spawn: () => reached('Bun.spawn'),
    spawnSync: () => reached('Bun.spawnSync'),
    $: () => reached('Bun.$'),
    connect: () => reached('Bun.connect'),
    udpSocket: () => reached('Bun.udpSocket'),
  })
  globalThis.fetch = Object.assign(async () => reached('fetch'), { preconnect: () => undefined })
  globalThis.WebSocket = class {
    constructor() {
      reached('WebSocket')
    }
  } as unknown as typeof WebSocket
  net.Socket.prototype.connect = () => reached('socket')
  dns.lookup = (() => reached('dns.lookup')) as unknown as typeof dns.lookup
  dns.promises.lookup = (async () => reached('dns.lookup')) as unknown as typeof dns.promises.lookup
  dgram.createSocket = (() => reached('dgram')) as unknown as typeof dgram.createSocket
  Object.assign(dns, { Resolver: recorder('dns.Resolver') })
  Object.assign(dns.promises, { Resolver: recorder('dns.Resolver') })
  Object.assign(workers, { Worker: recorder('worker_threads.Worker') })
  Object.assign(globalThis, { Worker: recorder('Worker') })
  syncBuiltinESMExports()
}
recordOutbound()
