// Closes every way out of this process, except the stand-in programs it is told it may start.
// Imported for its effect by the two hosts that tests start: live-server.ts and flows/host.ts.
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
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
const connect = net.Socket.prototype.connect
await import('./record-outbound.js')
const closed = net.Socket.prototype.connect
// A pipe to a stand-in program is a socket too. It is open already and names no address.
net.Socket.prototype.connect = function (this: net.Socket, ...given: unknown[]) {
  const [to] = given.flat() as [{ fd?: unknown } | undefined]
  const pipe = typeof to?.fd === 'number' && !['host', 'port', 'path'].some((key) => key in to)
  return Reflect.apply(pipe ? connect : closed, this, given) as net.Socket
}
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
