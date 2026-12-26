// Replaces every way out of the Mac with a recorder. Import it before anything else.
import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'

export const calls: string[] = []
const reached = (name: string) => {
  calls.push(name)
  process.stderr.write('OUTBOUND ' + name + '\n')
  throw Object.assign(new Error('recorded ' + name), { recorded: true })
}
const processes = childProcess as unknown as Record<string, unknown>
for (const name of ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'])
  processes[name] = () => reached('child_process.' + name)
Object.assign(Reflect.get(globalThis, 'Bun') as object, {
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
syncBuiltinESMExports()
