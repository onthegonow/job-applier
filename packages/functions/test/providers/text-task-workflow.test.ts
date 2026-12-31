import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'kysely'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuState } from '@pikku/core/state'
import { pikkuServices } from '#pikku/setup'
import {
  clearTextTask,
  saveTextCheck,
  startTextCheck,
  watchTextTask,
} from '../../src/functions/assistant/text-task.function.js'
import { claudeHasPlugin } from '../lib/fixtures/assistant-server.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { openGates } from '../../src/job-applier/open-gates.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { database } from '../lib/fixtures/assistant-server.js'
import { fakeProvider, type FakeReply } from './fake-provider.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { setEnv } from '../lib/fixtures/set-env.js'

const quiet = () => {}
const logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet }

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-workflow-'))
  setEnv(t, {
    JOB_APPLIER_ROOT: root,
    // Any folder stands in for the installed app.
    JOB_APPLIER_CLAUDE_APP: root,
    FRONTEND_URL: 'http://127.0.0.1:4999',
  })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

/** The compiled workflow and its real step functions, with the pauses skipped. */
async function inProcess(t: TestContext) {
  folder(t)
  const db = await database()
  t.after(() => db.destroy())
  claudeHasPlugin()
  const workflows = new InMemoryWorkflowService()
  await pikkuServices(async () => ({}))(
    {} as never,
    { logger, kysely: db, workflowService: workflows } as never,
  )
  const steps = {
    startTextCheck,
    watchTextTask,
    saveTextCheck,
    clearTextTask,
  }
  const rpc = {
    rpcWithWire: (name: keyof typeof steps, data: never, wire: never) =>
      steps[name].func({ kysely: db, logger } as never, data, wire),
  }
  // Once per test. Bun undoes two of these in the wrong order, and every later file in the
  // process would then get timers that fire at once.
  if (!('mock' in setTimeout))
    t.mock.method(globalThis, 'setTimeout', (run: () => void) => setImmediate(run))
  // This service keeps runs in memory. A task looks for its run in the database.
  await db
    .insertInto('workflowRuns')
    .values({
      workflowRunId: 'run',
      workflow: 'checkText',
      status: 'running',
      input: '{}',
    } as never)
    .execute()
  const run = (provider?: string) =>
    workflows.startWorkflow('checkText', { provider }, { type: 'internal' }, rpc as never, {
      inline: true,
      runId: 'run',
    })
  return { db, workflows, run }
}

const codeOf = async (workflows: InMemoryWorkflowService, name: string) =>
  (await workflows.getRunHistory('run')).reverse().find((step) => step.stepName === name)?.error
    ?.code

function use(t: TestContext, script: FakeReply[]) {
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  return provider
}

void test('a provider that answers in start is ready on the first check', async (t) => {
  const provider = use(t, [{ answer: '{"sum":42}' }])
  const { workflows, run } = await inProcess(t)
  await run()
  assert.deepEqual((await workflows.getRun('run'))?.output, { correct: true })
  assert.equal(provider.calls.length, 1)
  const history = await workflows.getRunHistory('run')
  assert.equal(history.filter((step) => step.stepName.startsWith('Wait for')).length, 1)
  assert.doesNotMatch(JSON.stringify(history), /synthetic|"sum"/i, 'a prompt or answer was stored')
  const state = await provider.check(provider.calls[0].taskId)
  assert.equal(state.state, 'failed', 'the text is cleared once the result is saved')
})

void test('Pikku repeats an interrupted start under the same key, and no other failure', async (t) => {
  const failure = (code: 'interrupted' | 'signed_out'): FakeReply => ({
    error: { code, message: 'Synthetic.', effects: 'none' },
  })
  const provider = use(t, [failure('interrupted'), { answer: '{"sum":42}' }])
  const first = await inProcess(t)
  await first.run()
  assert.equal(provider.calls.length, 2)
  assert.equal(provider.calls[0].taskId, provider.calls[1].taskId)

  const signedOut = use(t, [failure('signed_out'), { answer: '{"sum":42}' }])
  const second = await inProcess(t)
  await assert.rejects(second.run())
  assert.equal(signedOut.calls.length, 1)
  assert.equal((await second.workflows.getRun('run'))?.status, 'failed')
  assert.equal(await codeOf(second.workflows, 'Save the answer'), 'signed_out')
})

void test('a task nobody answers ends the run as a timeout and is withdrawn', async (t) => {
  const app = await localApp(t, { env: { JOB_APPLIER_CLAUDE_APP: tmpdir() } })
  // Three looks in the twelve hours are enough to see them end.
  const { nodes } = pikkuState(null, 'workflows', 'meta').backUpTextTask
  const wait = Object.values(nodes!).find((node) => 'everyExpr' in node) as { everyExpr: unknown }
  const { everyExpr } = wait
  wait.everyExpr = '6h'
  t.after(() => (wait.everyExpr = everyExpr))
  await app.start()
  claudeHasPlugin()
  const { runId } = await app.rpc().startWorkflow('checkText', { provider: 'claude' })
  const run = await until('the end', async () => {
    const found = await app.runs.getRun(runId)
    return found?.status !== 'running' && found
  })
  assert.deepEqual([run.status, run.error?.message], ['failed', 'The task took too long.'])
  const task = await app.db
    .selectFrom('jobApplierAssistantTasks')
    .selectAll()
    .executeTakeFirstOrThrow()
  assert.deepEqual([task.state, task.errorCode, task.prompt], ['failed', 'timeout', null])
  assert.equal(await taskQueue(app.db).claim(task.taskId, 'late'), null)
})

void test('an answer that cannot be saved fails the run and leaves no text behind', async (t) => {
  const provider = use(t, [{ answer: '{"sum":42}' }])
  const { workflows, run } = await inProcess(t)
  t.mock.method(provider, 'collect', () => Promise.reject(new Error('Synthetic storage failure')))
  await assert.rejects(run())
  assert.equal((await workflows.getRun('run'))?.status, 'failed')
  assert.equal((await provider.check(provider.calls[0].taskId)).state, 'failed')
})

void test('a start step that runs again attaches to the same task', async (t) => {
  const { db } = await inProcess(t)
  const wire = { workflowStep: { invocationId: 'stable-key', runId: 'run' } } as never
  const start = () => startTextCheck.func({ kysely: db } as never, { provider: 'claude' }, wire)
  assert.deepEqual(await start(), { taskId: 'stable-key', provider: 'claude' })
  const claim = await taskQueue(db).claim('stable-key', 'worker')
  await start()
  assert.deepEqual(await taskQueue(db).waiting(), [])
  const sent = await taskQueue(db).submit('stable-key', claim!.claimToken, '{"sum":42}')
  assert.equal(sent.result, 'accepted')
})

void test('a task is withdrawn when its run was cancelled, failed or deleted', async (t) => {
  const { db } = await inProcess(t)
  const queue = taskQueue(db)
  const offer = (taskId: string, runId: string) =>
    queue.offer({
      taskId,
      runId,
      provider: 'claude',
      kind: 'text',
      prompt: 'synthetic',
      schema: {},
      deadlineMs: 60_000,
    })
  for (const status of ['cancelled', 'failed'] as const) {
    await offer(status, 'run')
    const claim = await queue.claim(status, 'worker')
    assert.ok(claim, 'the run still waits')
    await db.updateTable('workflowRuns').set({ status }).execute()
    assert.equal((await queue.submit(status, claim.claimToken, '{}')).result, 'refused')
    assert.equal((await queue.read(status))?.prompt, null)
    await db.updateTable('workflowRuns').set({ status: 'running' }).execute()
  }
  await offer('deleted', 'gone')
  assert.deepEqual(await queue.waiting(), [])
  assert.equal(await queue.claim('deleted', 'worker'), null)
})

void test('a run survives a killed app while it waits, and offers its task once', async (t) => {
  const app = await localApp(t, { env: { JOB_APPLIER_CLAUDE_APP: tmpdir() } })
  await app.start('30s')
  claudeHasPlugin()
  const { runId } = await app.rpc().startWorkflow('checkText', { provider: 'claude' })
  const steps = app.db.selectFrom('workflowStep').where('workflowRunId', '=', runId)
  await until('the wait', () =>
    steps.select('status').where('status', '=', 'scheduled').executeTakeFirst(),
  )
  await app.kill()

  // The restarted app takes the pause up again, and the task is still the same one.
  const queue = taskQueue(app.db)
  await app.start('30s')
  const [{ taskId }, ...more] = await queue.waiting()
  assert.deepEqual(more, [])
  const claim = await queue.claim(taskId, 'worker')
  assert.equal((await queue.submit(taskId, claim!.claimToken, '{"sum":42}')).result, 'accepted')
  // Half a minute later the pause ends.
  await app.kill()
  await sql`update workflow_step set created_at='2026-01-01T00:00:00.000Z',
    updated_at='2026-01-01T00:00:00.000Z' where status='scheduled'`.execute(app.db)
  await app.start('30s')

  const run = await until('the end', async () => {
    const found = await app.runs.getRun(runId)
    return found?.status !== 'running' && found
  })
  assert.equal(run.status, 'completed')
  const tasks = await app.db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
  assert.deepEqual(
    tasks.map((task) => [task.state, task.claims, task.prompt, task.answer]),
    [['answered', 1, null, null]],
  )
})

void test('a run goes on at once when a worker ends its task, without the next look', async (t) => {
  const app = await localApp(t, { env: { JOB_APPLIER_CLAUDE_APP: tmpdir() } })
  // The pause between two looks lasts for the whole test, so only the worker can end the wait.
  await app.start('30s')
  claudeHasPlugin()
  const queue = taskQueue(app.db)
  const ending = async (
    end: (task: { taskId: string; claimToken: string }) => Promise<unknown>,
  ) => {
    const { runId } = await app.rpc().startWorkflow('checkText', { provider: 'claude' })
    const [{ taskId }] = await until('the task', async () => {
      const waiting = await queue.waiting()
      return waiting.length > 0 && waiting
    })
    const gate = await until('the watch', async () => (await queue.read(taskId))?.waiterRunId)
    await until('the gate', async () => (await app.runs.getRun(gate))?.status === 'suspended')
    assert.deepEqual(await openGates(app.runs), [], 'the person is not asked')
    const { claimToken } = (await queue.claim(taskId, 'worker'))!
    const startedAt = performance.now()
    await end({ taskId, claimToken })
    const run = await until('the end', async () => {
      const found = await app.runs.getRun(runId)
      return found?.status !== 'running' && found
    })
    assert.ok(performance.now() - startedAt < 2000)
    assert.equal((await queue.read(taskId))?.waiterRunId, null)
    return run.status
  }
  const rpc = app.rpc()
  const answer = '{"sum":42}'
  const submitted = await ending((task) => rpc.invoke('submitAssistantTask', { ...task, answer }))
  assert.equal(submitted, 'completed')
  const reason = 'needs_user'
  const released = await ending((task) => rpc.invoke('releaseAssistantTask', { ...task, reason }))
  assert.equal(released, 'failed')
})

// Answers no turn until three have been asked, so work done one after another would never end.
const threeTogether = String.raw`
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
if (process.argv[2] !== 'app-server') process.exit(0)
mkdirSync('turns', { recursive: true })
const emit = (message) => console.log(JSON.stringify(message))
const thread = { id: '00000000-0000-4000-8000-0000000000aa' }
createInterface({ input: process.stdin }).on('close', () => process.exit(0)).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'account/read') return emit({ id, result: { account: { type: 'chatgpt' } } })
  emit({ id, result: { thread, turn: { id: 'turn' }, isolatedDynamicTools: true, data: [] } })
  if (method !== 'turn/start') return
  writeFileSync('turns/' + process.pid, '')
  const wait = setInterval(() => {
    if (readdirSync('turns').length < 3) return
    clearInterval(wait)
    const item = { type: 'agentMessage', text: '{"sum":42}' }
    emit({ method: 'item/completed', params: { threadId: thread.id, turnId: 'turn', item } })
    emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'turn', status: 'completed' } } })
  }, 5)
})
`

void test('text tasks of several runs are done side by side, whichever assistant has them', async (t) => {
  const app = await localApp(t, {
    env: { JOB_APPLIER_CLAUDE_APP: tmpdir() },
    assistant: threeTogether,
  })
  await app.start()
  claudeHasPlugin()
  const begin = (provider: string) =>
    Promise.all([1, 2, 3].map(() => app.rpc().startWorkflow('checkText', { provider })))
  const completed = (runs: { runId: string }[]) =>
    until('three finished runs', async () => {
      const found = await Promise.all(runs.map(({ runId }) => app.runs.getRun(runId)))
      assert.ok(!found.some((run) => run?.status === 'failed'), app.output())
      return found.every((run) => run?.status === 'completed')
    })
  await completed(await begin('codex'))

  // A desktop assistant sees all three at once, and its workers may finish in any order.
  const queue = taskQueue(app.db)
  const runs = await begin('claude')
  await until('three waiting tasks', async () => (await queue.waiting()).length === 3)
  const claims = await Promise.all(
    (await queue.waiting()).map(async ({ taskId }) => ({
      taskId,
      claim: await queue.claim(taskId, 'one session'),
    })),
  )
  for (const { taskId, claim } of claims.reverse())
    assert.equal((await queue.submit(taskId, claim!.claimToken, '{"sum":42}')).result, 'accepted')
  await completed(runs)
})
