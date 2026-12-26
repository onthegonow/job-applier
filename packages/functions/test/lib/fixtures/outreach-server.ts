// The packaged server's start order, with every way out recorded except the stand-in assistant.
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
const { spawn, execFile } = childProcess
const bunSpawn = Bun.spawn
const assistant = process.argv[2]
await import('./record-outbound.js')
const only =
  (run: typeof spawn | typeof execFile) =>
  (binary: string, ...rest: unknown[]) => {
    if (binary !== assistant) throw new Error('recorded ' + binary)
    return (run as (...all: unknown[]) => unknown)(binary, ...rest)
  }
Object.assign(childProcess, { spawn: only(spawn), execFile: only(execFile) })
// Bun runs child_process through its own spawn.
Object.assign(Bun, {
  spawn: (command: string[] | { cmd: string[] }, ...rest: unknown[]) => {
    const [binary] = Array.isArray(command) ? command : command.cmd
    if (binary !== assistant) throw new Error('recorded ' + binary)
    return (bunSpawn as (...all: unknown[]) => unknown)(command, ...rest)
  },
})
syncBuiltinESMExports()
await import('./preview-server.js')
// The five-minute check, on demand.
const { pikkuState } = await import('@pikku/core/state')
process.on('SIGUSR2', () => {
  const scheduler = pikkuState(null, 'package', 'singletonServices')?.schedulerService
  void scheduler?.scheduleRPC(1, 'monitorOutreach', null)
})
