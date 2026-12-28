// What `pikku dev` runs on during the scenarios: its `--platform-services`. The app is the real one.
// Only its host is replaced: no way out of the process, no schedule that starts by itself, and no
// long pause.
import '../closed-process.js'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { addFunction } from '@pikku/core/function'
import { runScheduledTask } from '@pikku/core/scheduler'
import { InMemoryQueueService } from '@pikku/core/services/in-memory-queue'
import { pikkuState } from '@pikku/core/state'
import { parseDurationString } from '@pikku/core/utils'
import { InMemorySchedulerService } from '@pikku/schedule'
import { pikkuPlatformServices } from '#pikku/setup'
import { withoutRetryDelays } from '../quick-retries.js'
import { guardAddress, guardFolder } from './folders.js'

globalThis.setTimeout = withoutRetryDelays(globalThis.setTimeout)
/**
 * The one way out: an address in replies.json of the data folder gets the JSON written there, and
 * nothing is sent. sent.log has what it was given.
 */
const refused = globalThis.fetch
const inData = (name: string) => join(process.env.JOB_APPLIER_ROOT ?? '', name)
globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    const replies = existsSync(inData('replies.json'))
      ? (JSON.parse(readFileSync(inData('replies.json'), 'utf8')) as Record<string, unknown>)
      : {}
    if (!(url in replies)) return refused(input, init)
    const { method = 'GET', body } = init ?? {}
    appendFileSync(inData('sent.log'), JSON.stringify({ url, method, body }) + '\n')
    return Response.json(replies[url])
  },
  { preconnect: () => undefined },
)

/**
 * A wait that looks again and again still looks as often as it would, only sooner, so it also gives
 * up sooner. The app looks twenty times whether ChatGPT read a message: five seconds here.
 */
const longestPauseMs = 250

/** No schedule starts by itself. A scenario starts the one it needs, see `runsSchedule`. */
class QuickScheduler extends InMemorySchedulerService {
  constructor(private readonly longestMs: number) {
    super()
  }
  override async start() {}
  override scheduleRPC(...[delay, ...rest]: Parameters<InMemorySchedulerService['scheduleRPC']>) {
    const ms = typeof delay === 'string' ? parseDurationString(delay) : delay
    return super.scheduleRPC(Math.min(ms, this.longestMs), ...rest)
  }
}
/**
 * `scenario.runScheduledTask` runs a schedule in the process of `pikku scenario run`, which has no
 * database. This runs it here, in the app. It is added the way Pikku adds what its scenarios need
 * (`registerScenarioInstrumentation`): to this running server only, so the product never has it.
 */
function addScheduleRunner() {
  const name = 'scenarioRunSchedule'
  const func = async (_services: unknown, task: { name: string }) => {
    await runScheduledTask(task)
    return { ran: task.name }
  }
  addFunction(name, { func, auth: false })
  pikkuState(null, 'function', 'meta')[name] = {
    ...{ pikkuFuncId: name, inputSchemaName: null, outputSchemaName: null },
    ...{ expose: true, sessionless: true, tags: ['pikku'] },
  }
}
/** Pikku's own holds each job back for 100 to 300 ms. */
class QuickQueue extends InMemoryQueueService {
  override add(...[name, data, options]: Parameters<InMemoryQueueService['add']>) {
    return super.add(name, data, { ...options, delay: options?.delay ?? 1 })
  }
}

export const createPlatformServices = pikkuPlatformServices((env) => {
  // Refused before the app is built: somebody's real folder or address.
  for (const name of ['JOB_APPLIER_ROOT', 'JOB_APPLIER_RUNTIME_DB', 'HOME'])
    guardFolder(env[name] ?? '/')
  guardAddress(env.API_URL ?? '')
  process.env.PATH = join(env.FLOW_TEMPORARY ?? '', 'bin')
  // Pikku holds this open. It closes when Pikku ends, even when it is killed.
  process.stdin.on('close', () => process.exit(0)).resume()
  // The address the app gives its assistant. Pikku picks the port, so only the host knows it.
  process.env.FRONTEND_URL = env.API_URL
  addScheduleRunner()
  return {
    schedulerService: new QuickScheduler(longestPauseMs),
    queueService: new QuickQueue(),
  }
})
