// Preview mode closes the ways out of this process, not its callers, so code
// added later is refused by default. Imported before any service or cron exists.
import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { previewError, previewMode } from './preview.js'

type Methods = Record<string, unknown>
const runFile = childProcess.execFile

function refuse(): never {
  throw previewError()
}
const refuseAsync = async (): Promise<never> => refuse()

function replace(target: object, names: string[], refusal: unknown) {
  for (const name of names)
    if (typeof (target as Methods)[name] === 'function') {
      ;(target as Methods)[name] = refusal
      // Fail closed: a route that cannot be replaced must stop the preview from starting.
      if ((target as Methods)[name] !== refusal) throw previewError()
    }
}

/** The bundled PDF renderer is the only process a preview may start. It prints local HTML offline. */
export const runRenderer = ((file: string, args: string[], ...rest: unknown[]) => {
  const [install, envFile, script, ...extra] = args
  if (
    install !== '--no-install' ||
    envFile !== '--no-env-file' ||
    !/[\\/](?:pdf-renderer[\\/]worker\.mjs|job-applier[\\/]pdf-renderer\.ts)$/.test(script ?? '') ||
    extra.length
  )
    refuse()
  return (runFile as (...all: unknown[]) => unknown)(file, args, ...rest)
}) as typeof childProcess.execFile

function closeProcess() {
  replace(
    childProcess,
    ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'],
    refuse,
  )
  replace(
    Reflect.get(globalThis, 'Bun') as object,
    ['spawn', 'spawnSync', '$', 'connect', 'udpSocket'],
    refuse,
  )
  replace(net.Socket.prototype, ['connect'], refuse)
  replace(dgram, ['createSocket'], refuse)
  const lookups = (target: object) =>
    Object.keys(target).filter((name) => /^(?:lookup|resolve|reverse)/.test(name))
  replace(dns, lookups(dns), refuse)
  replace(dns.promises, lookups(dns.promises), refuseAsync)
  replace(globalThis, ['fetch'], Object.assign(refuseAsync, { preconnect: () => undefined }))
  replace(globalThis, ['WebSocket', 'EventSource'], refuse)
  syncBuiltinESMExports()
}
if (previewMode()) closeProcess()

function methodNames(service: object): string[] {
  const names = new Set<string>()
  for (let at = service; at && at !== Object.prototype; at = Object.getPrototypeOf(at))
    for (const name of Object.getOwnPropertyNames(at))
      if (
        name !== 'constructor' &&
        typeof Object.getOwnPropertyDescriptor(at, name)?.value === 'function'
      )
        names.add(name)
  return [...names]
}

// What a held service may still do: read, report and shut down.
const readOnly =
  /^(?:get|list|find|is|count|inspect|reconstruct|read|stop|close$|init$|on[A-Z]|wireQueueWorkers$|registerWorkflowVersions$|upsertWorkflowVersion|updateWorkflowVersionStatus|mirrored$|nowMs$|json|logger$)/
const quietStarts = new Set(['start', 'startRecovery'])

/**
 * The host starts cron, triggers and workflow recovery itself, before any
 * lifecycle hook runs. Its own service objects are changed here, while the
 * services are being created, so those starts do nothing.
 */
export function holdBackgroundWork(host: {
  schedulerService?: object
  queueService?: object
  triggerService?: object
  workflowService?: object
}): void {
  for (const service of [
    host.schedulerService,
    host.queueService,
    host.triggerService,
    host.workflowService,
  ]) {
    if (!service) continue
    for (const name of methodNames(service))
      if (quietStarts.has(name)) replace(service, [name], async () => undefined)
      else if (!readOnly.test(name)) replace(service, [name], refuseAsync)
  }
}
