// Preview mode closes the ways out of this process, not its callers, so code
// added later is refused by default. Imported before any service or cron exists.
import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import workers from 'node:worker_threads'
import { macPdfScript } from '../job-applier/mac-pdf-script.js'
import { assertWholeCopy, previewError, previewMode } from './preview.js'

type Methods = Record<string, unknown>
const runFile = childProcess.execFile
const bun = Reflect.get(globalThis, 'Bun') as Methods & { dns: object }
// Pikku loads this file without a Bun global while it builds schemas.
const realSpawn = bun?.spawn

function refuse(): never {
  throw previewError()
}
const refuseAsync = async (): Promise<never> => refuse()
// Stands in for ready-made clients, which are used through their members.
const closed = new Proxy(refuse, { get: refuse })

function replace(target: object, names: string[], refusal: unknown) {
  for (const name of names)
    if (name in target) {
      ;(target as Methods)[name] = refusal
      // Fail closed: a route that cannot be replaced must stop the preview from starting.
      if ((target as Methods)[name] !== refusal) throw previewError()
    }
}

/**
 * Starts one process its caller has already checked in full. execFile starts it through
 * Bun.spawn before it returns, and nothing else can run during that call, so the way out
 * is open for this process only.
 */
function startAllowed(file: string, args: string[], rest: unknown[]): unknown {
  const start = () => (runFile as (...all: unknown[]) => unknown)(file, args, ...rest)
  if (!previewMode()) return start()
  bun.spawn = realSpawn
  try {
    return start()
  } finally {
    replace(bun, ['spawn'], refuse)
  }
}

/** Prints local HTML offline. A preview may start this renderer and the Mac PDF script only. */
export const runRenderer = ((file: string, args: string[], ...rest: unknown[]) => {
  const [install, envFile, script, ...extra] = args
  if (
    install !== '--no-install' ||
    envFile !== '--no-env-file' ||
    !/[\\/](?:pdf-renderer[\\/]worker\.mjs|job-applier[\\/]pdf-renderer\.ts)$/.test(script ?? '') ||
    extra.length
  )
    refuse()
  return startAllowed(file, args, rest)
}) as typeof childProcess.execFile

/** The Mac app's PDF script, and no other: osascript could control any app on this Mac. */
export const runMacPdfScript = ((file: string, args: string[], ...rest: unknown[]) => {
  const [flag, language, inline, script, ...extra] = args
  if (
    file !== '/usr/bin/osascript' ||
    flag !== '-l' ||
    language !== 'JavaScript' ||
    inline !== '-e' ||
    script !== macPdfScript ||
    extra.length
  )
    refuse()
  return startAllowed(file, args, rest)
}) as typeof childProcess.execFile

function closeProcess() {
  replace(
    childProcess,
    ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'],
    refuse,
  )
  replace(
    bun,
    [
      ...['spawn', 'spawnSync', '$', 'connect', 'udpSocket', 'cron', 'openInEditor'],
      ...['SQL', 'postgres', 'RedisClient', 'S3Client', 'FetchSession'],
    ],
    refuse,
  )
  replace(bun, ['sql', 'redis', 's3'], closed)
  // Bun keeps its own fetch and WebView read-only. A dead proxy stops that fetch, unless a
  // caller names another proxy. A WebView can still be made, but not used.
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY'])
    process.env[name] = process.env[name.toLowerCase()] = 'http://127.0.0.1:1'
  process.env.NO_PROXY = process.env.no_proxy = ''
  const view = (bun.WebView as { prototype: object } | undefined)?.prototype
  if (view)
    replace(
      view,
      Object.entries(Object.getOwnPropertyDescriptors(view))
        .filter(
          ([name, { value }]) =>
            typeof value === 'function' && !/^(?:constructor|close)$/.test(name),
        )
        .map(([name]) => name),
      refuse,
    )
  // A worker has its own untouched globals. Neither the server nor the renderer uses one.
  replace(globalThis, ['Worker'], refuse)
  replace(workers, ['Worker'], refuse)
  replace(net.Socket.prototype, ['connect'], refuse)
  replace(dgram, ['createSocket'], refuse)
  const lookups = (target: object) =>
    Object.keys(target).filter((name) =>
      /^(?:lookup|resolve|reverse|prefetch|Resolver$)/i.test(name),
    )
  replace(dns, lookups(dns), refuse)
  replace(dns.promises, lookups(dns.promises), refuseAsync)
  // An arrow function cannot be called with `new`, so the class gets the plain refusal.
  replace(dns.promises, ['Resolver'], refuse)
  replace(bun.dns, lookups(bun.dns), refuse)
  replace(globalThis, ['fetch'], Object.assign(refuseAsync, { preconnect: () => undefined }))
  replace(globalThis, ['WebSocket', 'EventSource'], refuse)
  syncBuiltinESMExports()
}
if (previewMode()) {
  // First of all, so a mix of live and copied folders stops before a database is opened.
  assertWholeCopy()
  closeProcess()
}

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
