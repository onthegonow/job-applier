// Shared by the setup tests; it has none of its own. Lint lets only `*.test.ts` files use
// processes, files and the environment. A temporary Mac: stand-ins for the assistants' programs
// that log every start, and the compiled workflows on an empty database.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuState, setSingletonServices } from '@pikku/core/state'
import type { z } from 'zod'
import { pikkuServices } from '#pikku/setup'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { setUpAssistant } from '../../src/functions/providers/provider.function.js'
import type { SetupInput, SetupView } from '../../src/functions/providers/provider.schemas.js'
import { QuickQueue } from '../lib/fixtures/local-app.js'
import { skipRetryDelays } from '../lib/fixtures/quick-retries.js'
import { setEnv } from '../lib/fixtures/set-env.js'
import { taskQueue, type TaskQueue } from '../../src/providers/task-queue.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'
import { bindTo, claudeHasPlugin, contentIn, database } from './assistant-server.test.js'

const quiet = () => {}
const logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet }

export type Plan = {
  account?: object | null
  answer?: unknown
  /** The structured error of a turn that fails. */
  error?: object
  resetsAt?: number
  exit?: boolean
  /** The turn starts and never ends. */
  hang?: boolean
  /** An older program, without a queue for its threads. */
  noQueue?: boolean
}

// Speaks the app-server protocol from plan.json beside it, and logs each start and prompt.
const program = String.raw`#!${process.execPath} --no-env-file
const fs = require('node:fs')
const path = require('node:path')
const here = (name) => path.join(__dirname, name)
fs.appendFileSync(here('started.log'), process.argv.slice(1).join(' ') + '\n')
const plan = JSON.parse(fs.readFileSync(here('plan.json'), 'utf8'))
if (plan.exit) process.exit(1)
const thread = { id: '00000000-0000-4000-8000-0000000000aa' }
const queued = () => fs.existsSync(here('queue.json')) ? JSON.parse(fs.readFileSync(here('queue.json'), 'utf8')) : []
const emit = (message) => console.log(JSON.stringify(message))
require('node:readline').createInterface({ input: process.stdin }).on('close', () => process.exit(0)).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'initialize') return emit({ id, result: { userAgent: 'codex/1.2.3' } })
  if (method === 'account/read') return emit({ id, result: { account: plan.account === undefined ? { type: 'chatgpt' } : plan.account, requiresOpenaiAuth: true } })
  if (method === 'account/rateLimits/read') return emit({ id, result: { rateLimits: { primary: { usedPercent: 100, resetsAt: plan.resetsAt } } } })
  if (method === 'thread/queue/list') return emit({ id, result: { data: queued() } })
  if (method === 'thread/queue/add') {
    if (plan.noQueue) return emit({ id, error: { message: 'unknown method' } })
    fs.writeFileSync(here('next-queue.json'), JSON.stringify([...queued(), params]))
    fs.renameSync(here('next-queue.json'), here('queue.json'))
    return emit({ id, result: {} })
  }
  // Installs as the real one does: a copy in its cache, and one entry each in its settings.
  if (/^(plugin|marketplace)\//.test(method)) {
    fs.appendFileSync(here('installs.log'), method + '\n')
    const home = process.env.CODEX_HOME
    const file = path.join(home, 'config.toml')
    const copy = path.join(home, 'plugins/cache/job-applier/job-applier')
    const table = method.startsWith('plugin') ? '\n[plugins."job-applier@job-applier"]\n' : '\n[marketplaces.job-applier]\n'
    const settings = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const at = settings.indexOf(table)
    if (/(add|install)$/.test(method) ? method === 'marketplace/add' && at >= 0 && !settings.includes(params.source) : at < 0)
      return emit({ id, error: { message: 'refused' } })
    const next = at < 0 ? -1 : settings.indexOf('\n[', at + 2)
    const rest = at < 0 ? settings : settings.slice(0, at) + (next < 0 ? '' : settings.slice(next))
    fs.rmSync(method.startsWith('plugin') ? copy : here('none'), { recursive: true, force: true })
    if (method === 'plugin/install') {
      const root = path.join(path.dirname(params.marketplacePath), '../..')
      const [plugin] = JSON.parse(fs.readFileSync(params.marketplacePath, 'utf8')).plugins
      const from = path.join(root, plugin.source.path)
      const { version } = JSON.parse(fs.readFileSync(path.join(from, 'plugin.json'), 'utf8'))
      fs.cpSync(from, path.join(copy, version), { recursive: true })
    }
    fs.writeFileSync(file, rest + (method === 'plugin/install' ? table + 'enabled = true\n'
      : method === 'marketplace/add' ? table + 'source_type = "local"\nsource = ' + JSON.stringify(params.source) + '\n' : ''))
  }
  emit({ id, result: { thread, turn: { id: 'turn' }, isolatedDynamicTools: true, data: [] } })
  if (method !== 'turn/start') return
  fs.appendFileSync(here('prompts.log'), JSON.stringify(params.input[0].text) + '\n')
  if (plan.hang) return
  const answers = Array.isArray(plan.answer) ? plan.answer : [plan.answer ?? { sum: 42 }]
  const turns = fs.readFileSync(here('prompts.log'), 'utf8').trim().split('\n').length
  const text = JSON.stringify(answers[Math.min(turns, answers.length) - 1])
  if (!plan.error) emit({ method: 'item/completed', params: { threadId: thread.id, turnId: 'turn', item: { type: 'agentMessage', text } } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'turn', status: plan.error ? 'failed' : 'completed', error: plan.error } } })
})
`
// Changes the settings as the real one was seen to do, and logs each call.
const pluginProgram = String.raw`#!${process.execPath} --no-env-file
const fs = require('node:fs')
const path = require('node:path')
const [, , ...args] = process.argv
if (args.shift() !== 'plugin') process.exit(1)
fs.appendFileSync(path.join(__dirname, 'installs.log'), args.join(' ') + '\n')
const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json')
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
const plugins = (all.enabledPlugins ??= {})
const markets = (all.extraKnownMarketplaces ??= {})
const [what, name, source] = args
if (what === 'uninstall' && name in plugins) delete plugins[name]
else if (what === 'install' && markets[name.split('@')[1]]) plugins[name] = true
else if (what === 'marketplace' && name === 'add') {
  const { name } = JSON.parse(fs.readFileSync(path.join(source, '.claude-plugin/marketplace.json'), 'utf8'))
  if (markets[name] && markets[name].source.path !== source) process.exit(1)
  markets[name] = { source: { source: 'directory', path: source } }
} else if (what === 'marketplace' && name === 'remove' && markets[source]) {
  delete markets[source]
  for (const key of Object.keys(plugins)) if (key.endsWith('@' + source)) delete plugins[key]
} else process.exit(1)
fs.mkdirSync(path.dirname(file), { recursive: true })
fs.writeFileSync(file, JSON.stringify(all, null, 2))
`
export type Installed = { chatGpt?: boolean; claude?: boolean }

/** Answers the next waiting task as a worker of the Claude app would. */
export async function answerAsWorker(queue: TaskQueue, answer: unknown) {
  let task
  while (!(task = (await queue.waiting())[0])) await new Promise((r) => setTimeout(r, 20))
  const claim = await queue.claim(task.taskId, 'worker')
  const { result } = await queue.submit(task.taskId, claim!.claimToken, JSON.stringify(answer))
  return { result, prompt: claim!.prompt }
}

/** The temporary Mac, with only what `installed` names on it. */
export function mac(t: TestContext, installed: Installed) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-setup-'))
  const chatGpt = join(root, 'codex')
  const claude = join(root, 'Claude.app')
  setEnv(t, {
    JOB_APPLIER_ROOT: root,
    FRONTEND_URL: 'http://127.0.0.1:4999',
    // Both are named, so a test never sees the assistants of the Mac it runs on.
    JOB_APPLIER_CODEX_BIN: chatGpt,
    JOB_APPLIER_CLAUDE_APP: claude,
    CODEX_HOME: join(root, 'assistant'),
    JOB_APPLIER_CLAUDE_BIN: join(root, 'claude'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-settings'),
  })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const install = ({ chatGpt: one, claude: two }: Installed) => {
    if (one !== undefined) rmSync(chatGpt, { force: true })
    if (one) writeFileSync(chatGpt, program, { mode: 0o755 })
    if (two === false) rmSync(claude, { recursive: true, force: true })
    if (two) mkdirSync(claude, { recursive: true })
    if (two) writeFileSync(join(root, 'claude'), pluginProgram, { mode: 0o755 })
  }
  const lines = (name: string) =>
    // The last line may still be on its way.
    existsSync(join(root, name))
      ? readFileSync(join(root, name), 'utf8').split('\n').slice(0, -1)
      : []
  const settings = join(root, 'local/settings.json')
  install(installed)
  mkdirSync(join(root, 'assistant'))
  // The program may be reading it: a rename never shows it half a file.
  const plan = (value: Plan) => {
    writeFileSync(join(root, 'next-plan.json'), JSON.stringify(value))
    renameSync(join(root, 'next-plan.json'), join(root, 'plan.json'))
  }
  plan({})
  return {
    root,
    plan,
    install,
    /** Every program started, by its path. */
    started: () => lines('started.log'),
    /** The assistant's own settings, in the temporary folder. */
    config: join(root, 'assistant/config.toml'),
    /** And Claude's. */
    claudeConfig: join(root, 'claude-settings/settings.json'),
    /** What was asked of either plugin installer. */
    installs: () => lines('installs.log'),
    /** The messages that wait in the assistant's threads. */
    queued: () => {
      const file = join(root, 'queue.json')
      return (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []) as {
        threadId: string
        clientUserMessageId: string
        input: { text: string }[]
      }[]
    },
    prompts: () => lines('prompts.log').map((line) => JSON.parse(line) as string),
    settings: () => (existsSync(settings) ? readFileSync(settings, 'utf8') : null),
    writeSettings(text: string) {
      mkdirSync(join(root, 'local'), { recursive: true })
      writeFileSync(settings, text)
    },
  }
}

/**
 * The compiled workflows with their real functions, on an empty tracker. Claude's plugin has
 * connected, unless `plugin` says otherwise.
 */
export async function app(t: TestContext, { plugin = true } = {}) {
  skipRetryDelays(t)
  const db = await database()
  if (plugin) claudeHasPlugin()
  t.after(() => db.destroy())
  const workflows = new InMemoryWorkflowService()
  // Waits keep their place in the workflow but not their length.
  const real = workflows as unknown as {
    scheduleSleep(runId: string, stepId: string, duration: unknown): Promise<boolean>
  }
  const scheduleSleep = real.scheduleSleep.bind(workflows)
  real.scheduleSleep = (runId, stepId) => scheduleSleep(runId, stepId, 50)
  const catalogSheets = localSheetStore(db)
  const services = {
    logger,
    kysely: db,
    content: contentIn(jobApplierPaths().root, logger),
    catalogSheets,
    workflowService: workflows,
    workflowRunService: workflows,
    // The app has Pikku's queue too. Without one a run does not wait for a child run at a gate.
    queueService: new QuickQueue(),
  }
  await pikkuServices(async () => ({}))({} as never, services as never)
  setSingletonServices(services as never)
  workflows.wireQueueWorkers()
  const functions = pikkuState(null, 'function', 'functions')
  const run = (name: string, data: unknown, wire: object = {}) =>
    (functions.get(name) as { func: (...args: unknown[]) => Promise<unknown> }).func(
      services,
      data,
      {
        ...wire,
        rpc: { startWorkflow, invoke: (other: string, input: unknown) => run(other, input) },
      },
    )
  const rpc = { rpcWithWire: run, startWorkflow }
  const begun: string[] = []
  // This service keeps runs in memory. A task looks for its run in the database.
  const begin = workflows.startWorkflow.bind(workflows)
  workflows.startWorkflow = async (...args: Parameters<typeof begin>) => {
    const [workflow, , , , options] = args
    const runId = options?.runId ?? crypto.randomUUID()
    // Pikku joins a child's ID to its parent's with `~`. Tasks belong to the parent.
    if (!runId.includes('~'))
      await db
        .insertInto('workflowRuns')
        .values({ workflowRunId: runId, workflow, status: 'running', input: '{}' } as never)
        .onConflict((conflict) => conflict.doNothing())
        .execute()
    args[4] = { ...options, runId }
    return begin(...args)
  }
  async function startWorkflow(name: string, input: unknown, options?: { runId: string }) {
    const runId = options?.runId ?? crypto.randomUUID()
    await workflows
      .startWorkflow(name, input as never, { type: 'internal' }, rpc as never, { runId })
      .catch(() => {})
    begun.push(runId)
    return { runId }
  }
  /** The run ended, or it pauses or waits for a task. */
  async function rests(runId: string) {
    const all = (await workflows.listRuns()).filter(({ id }) => id.startsWith(runId))
    if (all.find(({ id }) => id === runId)?.status !== 'running') return true
    if (all.some(({ status }) => status === 'suspended')) return true
    return (await workflows.getRunSteps(runId)).some(
      // A step that waits for a worker names its function. A pause has none.
      ({ status, rpcName }) => status === 'scheduled' && !rpcName,
    )
  }
  return {
    db,
    workflows,
    queue: taskQueue(db),
    bind: (...choice: Parameters<typeof bindTo> extends [unknown, ...infer Rest] ? Rest : never) =>
      bindTo(db, ...choice),
    start: startWorkflow,
    /** Calls one function as its route or schedule does. */
    run,
    /** Waits for every started run that does not pause. */
    async settled() {
      for (const runId of begun)
        while (!(await rests(runId))) await new Promise((r) => setTimeout(r, 1))
    },
    /** Waits for a run that pauses, and returns it. */
    async over(runId: string) {
      let run
      while (
        !(run = await workflows.getRun(runId)) ||
        !['completed', 'failed'].includes(run.status)
      )
        await new Promise((r) => setTimeout(r, 50))
      return run
    },
    setup: (input: z.infer<typeof SetupInput> = {}) =>
      setUpAssistant.func(services as never, input, { rpc: { startWorkflow } } as never) as Promise<
        z.infer<typeof SetupView>
      >,
  }
}
