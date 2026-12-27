// Shared by the setup tests; it has none of its own. Lint lets only `*.test.ts` files use
// processes, files and the environment. A temporary Mac: stand-ins for the assistants' programs
// that log every start, and the compiled workflows on an empty database.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuState } from '@pikku/core/state'
import type { z } from 'zod'
import { pikkuServices } from '#pikku/setup'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { setUpAssistant } from '../../src/functions/providers/provider.function.js'
import type { SetupInput, SetupView } from '../../src/functions/providers/provider.schemas.js'
import { taskQueue, type TaskQueue } from '../../src/providers/task-queue.js'
import { database } from './assistant-server.test.js'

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
}

// Speaks the app-server protocol from plan.json beside it, and logs each start and prompt.
const program = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const here = (name) => path.join(__dirname, name)
fs.appendFileSync(here('started.log'), process.argv.slice(1).join(' ') + '\n')
const plan = JSON.parse(fs.readFileSync(here('plan.json'), 'utf8'))
if (plan.exit) process.exit(1)
const thread = { id: '00000000-0000-4000-8000-0000000000aa' }
const emit = (message) => console.log(JSON.stringify(message))
require('node:readline').createInterface({ input: process.stdin }).on('close', () => process.exit(0)).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'initialize') return emit({ id, result: { userAgent: 'codex/1.2.3' } })
  if (method === 'account/read') return emit({ id, result: { account: plan.account === undefined ? { type: 'chatgpt' } : plan.account, requiresOpenaiAuth: true } })
  if (method === 'account/rateLimits/read') return emit({ id, result: { rateLimits: { primary: { usedPercent: 100, resetsAt: plan.resetsAt } } } })
  if (method === 'config/batchWrite') {
    fs.appendFileSync(here('edits.log'), JSON.stringify(params.edits) + '\n')
    const file = path.join(process.env.CODEX_HOME, 'config.toml')
    const toml = (value) => Array.isArray(value) || typeof value !== 'object' ? JSON.stringify(value)
      : '{ ' + Object.entries(value).map(([key, inner]) => key + ' = ' + JSON.stringify(inner)).join(', ') + ' }'
    const rest = fs.readFileSync(file, 'utf8').replace(/\n\[mcp_servers\.job-applier\][^[]*(\[(?!\w)[^[]*)*/, '')
    const lines = params.edits.filter(({ value }) => value !== null).map(({ keyPath, value }) => keyPath.split('.').pop() + ' = ' + toml(value))
    fs.writeFileSync(file, rest + (lines.length ? '\n[mcp_servers.job-applier]\n' + lines.join('\n') + '\n' : ''))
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
const names = [
  'JOB_APPLIER_ROOT',
  'FRONTEND_URL',
  'JOB_APPLIER_CODEX_BIN',
  'JOB_APPLIER_CLAUDE_APP',
  'CODEX_HOME',
]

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
  const before = names.map((name) => [name, process.env[name]] as const)
  const chatGpt = join(root, 'codex')
  const claude = join(root, 'Claude.app')
  process.env.JOB_APPLIER_ROOT = root
  process.env.FRONTEND_URL = 'http://127.0.0.1:4999'
  // Both are named, so a test never sees the assistants of the Mac it runs on.
  process.env.JOB_APPLIER_CODEX_BIN = chatGpt
  process.env.JOB_APPLIER_CLAUDE_APP = claude
  process.env.CODEX_HOME = join(root, 'assistant')
  t.after(() => {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    rmSync(root, { recursive: true, force: true })
  })
  const install = ({ chatGpt: one, claude: two }: Installed) => {
    if (one !== undefined) rmSync(chatGpt, { force: true })
    if (one) writeFileSync(chatGpt, program, { mode: 0o755 })
    if (two === false) rmSync(claude, { recursive: true, force: true })
    if (two) mkdirSync(claude, { recursive: true })
  }
  const lines = (name: string) =>
    existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8').trim().split('\n') : []
  const settings = join(root, 'local/settings.json')
  install(installed)
  mkdirSync(join(root, 'assistant'))
  const plan = (value: Plan) => writeFileSync(join(root, 'plan.json'), JSON.stringify(value))
  plan({})
  return {
    root,
    plan,
    install,
    /** Every program started, by its path. */
    started: () => lines('started.log'),
    /** The assistant's own settings, in the temporary folder. */
    config: join(root, 'assistant/config.toml'),
    edits: () => lines('edits.log').flatMap((line) => JSON.parse(line) as { keyPath: string }[]),
    prompts: () => lines('prompts.log').map((line) => JSON.parse(line) as string),
    settings: () => (existsSync(settings) ? readFileSync(settings, 'utf8') : null),
    writeSettings(text: string) {
      mkdirSync(join(root, 'local'), { recursive: true })
      writeFileSync(settings, text)
    },
    bind(automation: string, thread: string = crypto.randomUUID()) {
      mkdirSync(join(root, 'local/lead'), { recursive: true })
      writeFileSync(
        join(root, 'local/lead/binding.json'),
        JSON.stringify({ thread, automation, cursor: 'synthetic' }),
      )
    },
  }
}

/**
 * The compiled workflows with their real functions, on an empty tracker. Claude's plugin has
 * connected, unless `plugin` says otherwise.
 */
export async function app(t: TestContext, { plugin = true } = {}) {
  const db = await database()
  if (plugin) await taskQueue(db).seen('plugin')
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
    catalogSheets,
    workflowService: workflows,
    workflowRunService: workflows,
  }
  await pikkuServices(async () => ({}))({} as never, services as never)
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
  const rpc = { rpcWithWire: run }
  const ended: Promise<unknown>[] = []
  async function startWorkflow(name: string, input: unknown, options?: { runId: string }) {
    const runId = options?.runId ?? crypto.randomUUID()
    // This service keeps runs in memory. A task looks for its run in the database.
    await db
      .insertInto('workflowRuns')
      .values({ workflowRunId: runId, workflow: name, status: 'running', input: '{}' } as never)
      .execute()
    ended.push(
      workflows
        .startWorkflow(name, input as never, { type: 'internal' }, rpc as never, {
          inline: true,
          runId,
        })
        .catch(() => {}),
    )
    return { runId }
  }
  return {
    db,
    workflows,
    queue: taskQueue(db),
    start: startWorkflow,
    /** Calls one function as its route or schedule does. */
    run,
    /** Waits for every started run that does not pause. */
    settled: () => Promise.all(ended),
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
