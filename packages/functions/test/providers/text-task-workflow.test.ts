import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'kysely'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuServices } from '#pikku/setup'
import {
  checkTextTask,
  clearTextTask,
  saveTextCheck,
  startTextCheck,
} from '../../src/functions/assistant/text-task.function.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { database } from './assistant-server.test.js'
import { fakeProvider, type FakeReply } from './fake-provider.js'
import { host, logger } from './workflow-host.test.js'

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-workflow-'))
  const before = { root: process.env.JOB_APPLIER_ROOT, url: process.env.FRONTEND_URL }
  process.env.JOB_APPLIER_ROOT = root
  process.env.FRONTEND_URL = 'http://127.0.0.1:4999'
  t.after(() => {
    if (before.root === undefined) delete process.env.JOB_APPLIER_ROOT
    else process.env.JOB_APPLIER_ROOT = before.root
    if (before.url === undefined) delete process.env.FRONTEND_URL
    else process.env.FRONTEND_URL = before.url
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

/** The compiled workflow and its real step functions, with the pauses skipped. */
async function inProcess(t: TestContext) {
  folder(t)
  const db = await database()
  t.after(() => db.destroy())
  const workflows = new InMemoryWorkflowService()
  await pikkuServices(async () => ({}))(
    {} as never,
    { logger, kysely: db, workflowService: workflows } as never,
  )
  const steps = { startTextCheck, checkTextTask, saveTextCheck, clearTextTask }
  const rpc = {
    rpcWithWire: (name: keyof typeof steps, data: never, wire: never) =>
      steps[name].func({ kysely: db, logger } as never, data, wire),
  }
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
  const { db, workflows, run } = await inProcess(t)
  // The service resumes a run after its pause by itself.
  await run('claude').catch(() => {})
  while ((await workflows.getRun('run'))?.status === 'running') await sleep(5)
  const { status, error } = (await workflows.getRun('run'))!
  assert.deepEqual([status, error?.message], ['failed', 'The task took too long.'])
  assert.equal(await codeOf(workflows, 'Save the answer'), 'timeout')
  const task = await db.selectFrom('jobApplierAssistantTasks').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([task.state, task.errorCode, task.prompt], ['failed', 'timeout', null])
  assert.equal(await taskQueue(db).claim(task.taskId, 'late'), null)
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

void test(
  'a run survives a killed host while it waits, and offers its task once',
  { timeout: 90_000 },
  async (t) => {
    const file = join(folder(t), 'app.db')
    const db = await database(file)
    await sql`PRAGMA busy_timeout = 5000`.execute(db)
    const first = await host(file, 'claude')
    const runId = first.line
    const waiting = () =>
      db
        .selectFrom('workflowStep')
        .selectAll()
        .where('workflowRunId', '=', runId)
        .where('status', '=', 'scheduled')
        .executeTakeFirst()
    while (!(await waiting())) await sleep(20)
    await first.kill()

    const queue = taskQueue(db)
    const second = await host(file)
    t.after(async () => {
      await second.kill()
      await db.destroy()
    })
    const [{ taskId }] = await queue.waiting()
    const claim = await queue.claim(taskId, 'worker')
    assert.equal((await queue.submit(taskId, claim!.claimToken, '{"sum":42}')).result, 'accepted')

    const run = () =>
      db
        .selectFrom('workflowRuns')
        .selectAll()
        .where('workflowRunId', '=', runId)
        .executeTakeFirstOrThrow()
    // The pause keeps its deadline through the restart, so this takes up to half a minute.
    while ((await run()).status === 'running') await sleep(100)
    assert.equal((await run()).status, 'completed')
    const tasks = await db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
    assert.deepEqual(
      tasks.map((task) => [task.state, task.claims, task.prompt, task.answer]),
      [['answered', 1, null, null]],
    )
  },
)
