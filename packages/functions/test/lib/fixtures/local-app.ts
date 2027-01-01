// The app in this process, on a made-up data folder: the real workflows, functions, routes and
// database, with Pikku's own queue and recovery. Its pauses pass at once and no cron runs.
// `crash` ends it as a killed process would: its database closes, so nothing more is saved.
import assert from 'node:assert/strict'
import dns from 'node:dns'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fetch as route } from '#pikku/http'
import { rpcService } from '@pikku/core/rpc'
import { runScheduledTask } from '#pikku/scheduler'
import { InMemoryQueueService } from '@pikku/core/services/in-memory-queue'
import { getSingletonServices, pikkuState, setSingletonServices } from '@pikku/core/state'
import { parseDurationString } from '@pikku/core/utils'
import { KyselyLeaseService, KyselyWorkflowRunService, KyselyWorkflowService } from '@pikku/kysely'
import { InMemorySchedulerService } from '@pikku/schedule'
import { sql } from 'kysely'
import { createSingletonServices } from '../../../src/services.js'
import { shareDatabase } from '../../../src/lib/durable-storage.js'
import { lifecycle } from '../../../src/lifecycle.js'
import { jobApplierPaths } from '../../../src/job-applier/storage.js'
import { migratedFile, openDatabase, quietDatabase, syntheticFiles } from './synthetic.js'
import { contentIn } from './assistant-server.js'
import { skipRetryDelays } from './quick-retries.js'
import { setEnv } from './set-env.js'
import { until } from './until.js'
import '../../../.pikku/pikku-bootstrap.gen.js'

export { until }
const origin = 'http://127.0.0.1:4999'
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export class QuickQueue extends InMemoryQueueService {
  stopped = false
  names = new Set<string>()
  override async add(...[name, data, options]: Parameters<InMemoryQueueService['add']>) {
    // Work that asked to wait still lets other work go first.
    const quick = { delay: 0, backoff: { type: 'fixed', delay: 0 } as const }
    this.names.add(name)
    const hand = () => void (this.stopped || super.add(name, data, { ...options, ...quick }))
    if (options?.delay) setTimeout(hand, 10)
    else setImmediate(hand)
    return 'queued'
  }
  /** Jobs handed out and not ended: still at work, or about to be tried (again). */
  async unfinished() {
    const all = await Promise.all([...this.names].map((name) => this.inspect(name)))
    const sum = (count: (queue: (typeof all)[number]['counts']) => number) =>
      all.reduce((total, { counts }) => total + count(counts), 0)
    return { working: sum((c) => c.active), next: sum((c) => c.waiting + c.delayed) }
  }
}
type Pause = NonNullable<Parameters<typeof parseDurationString>[0]>
/** Pikku hands a pause over in milliseconds, or as the text the workflow gives. */
const milliseconds = (pause: number | string) =>
  typeof pause === 'number' ? pause : parseDurationString(pause as Pause)
const launchChecks = [
  'fillApprovedLines',
  'recoverCompanyResearch',
  'recoverLetterPdfs',
  'recoverPeerStudies',
  'recoverRequirements',
  'renewSearchIdeas',
  'suggestRulesSoon',
]

class QuickScheduler extends InMemorySchedulerService {
  launch = new Map<string, Promise<unknown>>()
  launching = 0
  /** Pauses this long, in milliseconds, last until `hurry`, for a test about a waiting run. */
  held?: number
  waiting: (() => Promise<unknown>)[] = []
  override async scheduleRPC(
    ...[delay, ...rest]: Parameters<InMemorySchedulerService['scheduleRPC']>
  ) {
    if (delay === 1) {
      // What the app asks for at launch. It runs the same way, where a test can wait for it.
      const services = getSingletonServices()
      const rpc = rpcService.getContextRPCService(services as never, {})
      const failed = (error: unknown) => services.logger.error(String(error))
      this.launching++
      const ended = () => void this.launching--
      this.launch.set(rest[0], rpc.rpcWithWire(rest[0], rest[1], {}).catch(failed).finally(ended))
      return 'launch'
    }
    if (milliseconds(delay) !== this.held) return super.scheduleRPC(1, ...rest)
    this.waiting.push(() => super.scheduleRPC(1, ...rest))
    return 'held'
  }
  async hurry() {
    this.held = undefined
    for (const go of this.waiting.splice(0)) await go()
  }
  override async start() {}
}

type Runtime = ConstructorParameters<typeof KyselyLeaseService>[0]
type Target = { func: (...args: unknown[]) => Promise<unknown> }

type Options = {
  /** Start from the made-up jobs 42 and 43 instead of an empty folder. */
  synthetic?: boolean
  /** Code of a stand-in Codex program. It runs in the data folder and logs its process ID to pids.log. */
  assistant?: string
  env?: Record<string, string>
}
export async function localApp(
  t: TestContext,
  { synthetic = false, assistant, env = {} }: Options = {},
) {
  skipRetryDelays(t)
  // No test reaches the network. One that needs an answer replaces these again.
  const offline = async () => {
    throw new Error('Tests are offline')
  }
  t.mock.method(dns.promises, 'lookup', offline as never)
  t.mock.method(globalThis, 'fetch', offline as never)
  const root = mkdtempSync(join(tmpdir(), 'job-applier-local-'))
  const file = join(root, 'data/pikku.db')
  mkdirSync(join(root, 'local'))
  if (synthetic) {
    syntheticFiles(root)
    await quietDatabase(file)
  } else await migratedFile(file)
  const binary = join(root, 'stand-in-assistant')
  if (assistant)
    writeFileSync(binary, '#!' + process.execPath + ' --no-env-file\n' + assistant, { mode: 0o700 })
  setEnv(t, {
    JOB_APPLIER_ROOT: root,
    FRONTEND_URL: origin,
    // Without a stand-in this names no file, so no installed assistant can start.
    JOB_APPLIER_CODEX_BIN: binary,
    ...env,
  })

  // The test's own connection stays open while the app's comes and goes.
  const db = openDatabase(file)
  await sql`pragma synchronous=off`.execute(db)
  const runtime = db as unknown as Runtime
  const runs = new KyselyWorkflowRunService(runtime)
  let app: Awaited<ReturnType<typeof boot>> | undefined
  const output: string[] = []
  const note = (...parts: unknown[]) => void output.push(parts.map(String).join(' '))

  let dying: { name: string; died: () => void } | undefined
  async function boot() {
    const kysely = openDatabase(file)
    await shareDatabase(kysely, { warn: note })
    await sql`pragma synchronous=off`.execute(kysely)
    const store = kysely as unknown as Runtime
    const queueService = new QuickQueue()
    const schedulerService = new QuickScheduler()
    const workflowService = new KyselyWorkflowService(store, {
      leaseService: new KyselyLeaseService(store),
    })
    workflowService.wireQueueWorkers()
    const startWorkflow = workflowService.startWorkflow.bind(workflowService)
    workflowService.startWorkflow = async (...args: Parameters<typeof startWorkflow>) => {
      if (args[0] !== dying?.name) return startWorkflow(...args)
      const { died } = dying
      dying = undefined
      await crash()
      died()
      return new Promise(() => {})
    }
    const logger = { info: note, warn: note, error: note, debug() {}, trace() {}, setLevel() {} }
    const services = await createSingletonServices(
      { port: 0, hostname: '127.0.0.1' } as never,
      {
        logger,
        kysely,
        content: contentIn(root, logger),
        schedulerService,
        queueService,
        workflowService,
        workflowRunService: new KyselyWorkflowRunService(store),
      } as never,
    )
    setSingletonServices(services)
    return { kysely, queueService, schedulerService, workflowService, services }
  }
  async function crash() {
    const dying = app
    app = undefined
    if (!dying) return
    dying.queueService.stopped = true
    for (const { taskId } of await dying.schedulerService.getAllTasks())
      await dying.schedulerService.unschedule(taskId)
    await dying.kysely.destroy()
    // Jobs already handed out fail here, on the closed database, with every retry they have left.
    // One that hangs never ends, so what is still at work is given 10 ms.
    const { queueService, schedulerService } = dying
    for (const end = performance.now() + 10; ;) {
      await pause(0)
      const { working, next } = await queueService.unfinished()
      if (!next && (!(working || schedulerService.launching) || performance.now() > end)) break
    }
  }
  /** The lines a stand-in has written to a file in the data folder. */
  const log = (name: string) => {
    const path = join(root, name)
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []
  }
  /** A dead app closes its assistant's input. In this process that has to be done for it. */
  const endAssistants = () => {
    for (const pid of log('pids.log'))
      try {
        process.kill(Number(pid), 'SIGKILL')
      } catch {
        // It has already ended.
      }
  }
  /** A dead process's claims last up to a minute. This is that minute passing. */
  const lapse = async () => {
    await sql`update workflow_step set lease_expires_at=1 where lease_expires_at is not null`.execute(
      db,
    )
    await sql`update pikku_lease set expires_at=1`.execute(db)
  }
  const restore: (() => void)[] = []
  t.after(async () => {
    await crash()
    endAssistants()
    await db.destroy()
    for (const undo of restore) undo()
    rmSync(root, { recursive: true, force: true })
  })

  return {
    root,
    file,
    db,
    runs,
    crash,
    lapse,
    log,
    /** Kills the app and its assistant, and lets the claims they held run out. */
    async kill() {
      await crash()
      endAssistants()
      await lapse()
    },
    paths: jobApplierPaths(root),
    output: () => output.join('\n'),
    /** Starts the app and lets it do what it does at launch. */
    async start(hold?: Pause) {
      await crash()
      app = await boot()
      app.schedulerService.held = hold === undefined ? undefined : milliseconds(hold)
      await lifecycle.beforeStart?.(app.services as never)
      await lifecycle.afterStart?.(app.services as never)
      const { launch } = app.schedulerService
      for (const check of launchChecks) assert.ok(launch.has(check), check + ' runs at launch')
      await app.workflowService.recoverWorkflows({ startup: true })
    },
    /** Ends the pauses that were held. From here on, none is. */
    hurry: () => app!.schedulerService.hurry(),
    /** The checks the app makes at launch have finished. */
    launched: () => Promise.all(app!.schedulerService.launch.values()),
    /** Runs one of the app's schedules now. */
    schedule: (name: string) => runScheduledTask({ name }),
    /** Kills the app just before or after the named function does its work. */
    dieAt(name: string, moment: 'before' | 'after') {
      const target = pikkuState(null, 'function', 'functions').get(name) as unknown as Target
      assert.ok(target, name)
      const work = target.func
      const undo = () => void (target.func = work)
      restore.push(undo)
      return new Promise<void>((died) => {
        target.func = async (...args) => {
          undo()
          if (moment === 'after') await work(...args)
          await crash()
          died()
          return new Promise(() => {})
        }
      })
    },
    /** Kills the app when it would start the named workflow, just after the save that asked for it. */
    dieStarting(name: string) {
      return new Promise<void>((died) => {
        dying = { name, died }
      })
    },
    /** The app's services as they are now, after any restart. */
    services: () => app!.services,
    rpc: () => rpcService.getContextRPCService(app!.services as never, {}),
    /** A request from the app's own page. */
    async request(method: string, path: string, body?: unknown) {
      const answer = await route(
        new Request(origin + path, {
          method,
          headers: {
            Host: new URL(origin).host,
            Origin: origin,
            'Content-Type': 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
      const text = await answer.text()
      return { status: answer.status, body: text ? JSON.parse(text) : undefined }
    },
    async post(path: string, body: unknown) {
      const { status, body: result } = await this.request('POST', path, body)
      assert.equal(status, 200, JSON.stringify(result) + '\n' + output.join('\n'))
      return result
    },
  }
}
