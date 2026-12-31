import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { KyselyLeaseService, KyselyWorkflowRunService, KyselyWorkflowService } from '@pikku/kysely'
import { sql, type Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { pikkuServices } from '#pikku/setup'
import '../../.pikku/pikku-bootstrap.gen.js'
import { assertDurableStorage, shareDatabase } from '../../src/lib/durable-storage.js'
import { nextRun } from '../../src/lib/start-once.js'
import { appDatabase, freshDatabase, openDatabase, scratchFile } from './fixtures/synthetic.js'

type Services = Parameters<typeof nextRun>[0]
type Again = Parameters<typeof nextRun>[1]['again']
const key = 'synthetic:one'

// The app's own database and Pikku's SQLite store, with the compiled
// `dispatchCodex` workflow. Only the functions its steps call are stand-ins.
async function setup(t: TestContext) {
  const kysely = await appDatabase(t)
  const pikkuKysely = kysely as unknown as ConstructorParameters<typeof KyselyLeaseService>[0]
  const store = new KyselyWorkflowService(pikkuKysely, {
    leaseService: new KyselyLeaseService(pikkuKysely),
  })
  await store.init()
  const quiet = () => {}
  await pikkuServices(async () => ({}))(
    {} as never,
    {
      logger: { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet },
      workflowService: store,
    } as never,
  )

  const steps = { turns: 0, run: async (): Promise<unknown> => ({}) }
  let state = 'done'
  const standIn = {
    rpcWithWire: async (name: string) => {
      if (name === 'claimAssistantTurn') {
        state = 'done'
        return { turn: 'mine', attempt: 1 }
      }
      if (name === 'settleAssistantTurn') state = 'blocked'
      if (name === 'lookForHumanCheck') return { next: 'none', rounds: [] }
      if (name === 'checkUsageLimit') return { limited: false, wait: '0s', rounds: [] }
      if (name !== 'startAssistantTurn') return { state, done: true }
      steps.turns++
      return steps.run()
    },
  }
  const services: Services = { kysely, workflowService: store }
  const wire = { type: 'rpc', id: 'synthetic' }
  // What a handler does. `started` is whether this caller was told to start the run.
  const start = async (again: Again, workflow = 'dispatchCodex', from = services) => {
    const next = await nextRun(from, { workflow, key, again })
    if (next.start) {
      try {
        // Pikku's rpc.startWorkflow makes this same call.
        await store.startWorkflow(
          workflow,
          { jobId: '42', requestId: '00000000-0000-4000-8000-000000000001' },
          wire,
          standIn as never,
          next.start,
        )
      } catch (error) {
        if (!(await store.getRun(next.runId))) throw error
      }
    }
    return { runId: next.runId, started: Boolean(next.start) }
  }
  const runs = async () =>
    (await kysely.selectFrom('workflowRuns').select('workflowRunId').execute()).length
  const savedId = async () =>
    (await kysely.selectFrom('jobApplierRunKeys').select('runId').executeTakeFirst())?.runId
  const forget = () => kysely.deleteFrom('jobApplierRunKeys').execute()
  return { kysely, pikkuKysely, store, steps, services, start, runs, savedId, forget }
}

void test('two callers at once share one run', async (t) => {
  const { steps, start, runs, savedId } = await setup(t)
  const results = await Promise.all([start('when-finished'), start('when-finished')])
  assert.equal(results[0].runId, results[1].runId)
  // Both looked before either started, so both tried.
  assert.deepEqual(
    results.map((result) => result.started),
    [true, true],
  )
  assert.equal(await runs(), 1)
  assert.equal(steps.turns, 1)
  assert.equal(await savedId(), undefined)
  assert.deepEqual(await start('never'), { runId: results[0].runId, started: false })
  assert.equal(await savedId(), results[0].runId)
})

void test('a second caller joins a run that is still working', async (t) => {
  const { steps, start, runs } = await setup(t)
  let finish = () => {}
  const working = new Promise<void>((entered) => {
    steps.run = () => {
      entered()
      return new Promise((resolve) => {
        finish = () => resolve({})
      })
    }
  })
  const first = start('when-finished')
  await working
  const second = await start('when-finished')
  assert.equal(second.started, false)
  finish()
  assert.deepEqual(await first, { runId: second.runId, started: true })
  assert.equal(await runs(), 1)
})

for (const status of ['running', 'suspended', 'compensating'] as const)
  void test(`a ${status} run has not ended, so it is returned`, async (t) => {
    const { store, start, runs } = await setup(t)
    const { runId } = await start('when-finished')
    await store.updateRunStatus(runId, status)
    for (const again of ['never', 'when-finished'] as const)
      assert.deepEqual(await start(again), { runId, started: false })
    assert.equal(await runs(), 1)
  })

void test('a caller that died before saving the key leaves a run the next caller finds', async (t) => {
  const { kysely, store, start, runs, savedId, forget } = await setup(t)
  const { runId } = await start('when-finished')
  await store.updateRunStatus(runId, 'running')
  await forget()
  assert.deepEqual(await start('when-finished'), { runId, started: false })
  assert.equal(await savedId(), runId)

  // The same death on a later run: the key still names the first one.
  await store.updateRunStatus(runId, 'completed')
  const second = await start('when-finished')
  await store.updateRunStatus(second.runId, 'running')
  await kysely.updateTable('jobApplierRunKeys').set({ runId }).execute()
  assert.deepEqual(await start('when-finished'), { runId: second.runId, started: false })
  assert.equal(await runs(), 2)
})

for (const outcome of ['success', 'failure'] as const)
  void test(`after ${outcome}, never returns the run and when-finished starts another`, async (t) => {
    const { store, steps, start, runs, savedId } = await setup(t)
    if (outcome === 'failure') steps.run = () => Promise.reject(new Error('Synthetic failure'))
    const first = await start('never')
    assert.equal(first.started, true)
    const status = outcome === 'success' ? 'completed' : 'failed'
    assert.equal((await store.getRun(first.runId))?.status, status)
    assert.deepEqual(await start('never'), { runId: first.runId, started: false })
    assert.equal(steps.turns, 1)

    const second = await start('when-finished')
    assert.equal(second.started, true)
    assert.notEqual(second.runId, first.runId)
    assert.equal(await savedId(), first.runId)
    assert.equal(await runs(), 2)
    assert.deepEqual(await start('never'), { runId: second.runId, started: false })
    assert.equal(await savedId(), second.runId)
  })

void test('an unrelated start error is thrown and saves nothing', async (t) => {
  const { start, runs, savedId } = await setup(t)
  await assert.rejects(start('never', 'noSuchWorkflow'), { name: 'WorkflowNotFoundError' })
  assert.equal(await runs(), 0)
  assert.equal(await savedId(), undefined)
})

void test('two workflows sharing a key each start their own run', async (t) => {
  const { store, services, start } = await setup(t)
  const work = { key, again: 'never' } as const
  const [one, other] = await Promise.all([
    nextRun(services, { ...work, workflow: 'dispatchCodex' }),
    nextRun(services, { ...work, workflow: 'researchCompany' }),
  ])
  assert.notEqual(one.runId, other.runId)
  for (const { runId } of [one, other]) assert.match(runId, /^[0-9a-f]{64}$/)

  // Each keeps its own run once both are saved.
  for (const [workflow, { runId }] of [
    ['dispatchCodex', one],
    ['researchCompany', other],
  ] as const) {
    assert.deepEqual(await start('never', workflow), { runId, started: true })
    assert.deepEqual(await start('never', workflow), { runId, started: false })
    assert.equal((await store.getRun(runId))?.workflow, workflow)
  }
  assert.deepEqual(await start('never'), { runId: one.runId, started: false })
})

void test('a workflow still starts after another with the same key had its run deleted', async (t) => {
  const { pikkuKysely, store, start } = await setup(t)
  const { runId } = await start('never')
  await start('never')
  await new KyselyWorkflowRunService(pikkuKysely).deleteRun(runId)
  const other = await start('never', 'researchCompany')
  assert.equal(other.started, true)
  assert.equal((await store.getRun(other.runId))?.workflow, 'researchCompany')
})

void test('never does not repeat finished work whose run was deleted', async (t) => {
  const { pikkuKysely, steps, start, runs, savedId } = await setup(t)
  const { runId } = await start('never')
  await start('never')
  await new KyselyWorkflowRunService(pikkuKysely).deleteRun(runId)
  assert.deepEqual(await start('never'), { runId, started: false })
  assert.equal(await runs(), 0)
  assert.equal(steps.turns, 1)
  assert.equal(await savedId(), runId)
})

void test('when-finished starts again after its run was deleted', async (t) => {
  const { pikkuKysely, start, savedId } = await setup(t)
  const { runId } = await start('when-finished')
  await start('never')
  assert.equal(await savedId(), runId)
  const runService = new KyselyWorkflowRunService(pikkuKysely)
  await runService.deleteRun(runId)
  const next = await start('when-finished')
  assert.equal(next.started, true)
  assert.notEqual(next.runId, runId)
  // The key still names the deleted run, and never finds the one that followed it.
  assert.deepEqual(await start('never'), { runId: next.runId, started: false })
  assert.equal(await savedId(), next.runId)
})

void test('inside a transaction it refuses and starts nothing', async (t) => {
  const { kysely, services, start, runs, savedId } = await setup(t)
  await assert.rejects(
    kysely
      .transaction()
      .execute((trx) => start('never', 'dispatchCodex', { ...services, kysely: trx })),
    /inside a database transaction/,
  )
  assert.equal(await runs(), 0)
  assert.equal(await savedId(), undefined)
  assert.equal((await start('never')).started, true)
})

void test('an ID that was handed out but not started is handed out again and never saved', async (t) => {
  const { services, start, savedId } = await setup(t)
  const work = { workflow: 'dispatchCodex', key, again: 'when-finished' } as const
  const first = await nextRun(services, work)
  assert.deepEqual(first.start, { runId: first.runId })
  assert.deepEqual(await nextRun(services, work), first)
  assert.equal(await savedId(), undefined)
  assert.deepEqual(await start('when-finished'), { runId: first.runId, started: true })
})

// Runs that start once need storage that keeps them.
const refused = {
  message: 'Job Applier cannot save its work, so it did not start. Your data has not been changed.',
}

async function storage(t: TestContext, leaseTable: boolean) {
  const kysely = await appDatabase(t)
  if (!leaseTable) await sql`drop table pikku_lease`.execute(kysely)
  return kysely
}

function saved(app: Kysely<DB>) {
  // Pikku types its own tables only, as with the scope service in lifecycle.ts.
  const kysely = app as unknown as ConstructorParameters<typeof KyselyLeaseService>[0]
  return new KyselyWorkflowService(kysely, { leaseService: new KyselyLeaseService(kysely) })
}

void test('the packaged app refuses to start when workflows are kept in memory', async (t) => {
  const kysely = await storage(t, true)
  await assert.rejects(
    assertDurableStorage({ workflowService: new InMemoryWorkflowService(), kysely }, true),
    refused,
  )
  await assert.rejects(assertDurableStorage({ workflowService: undefined, kysely }, true), refused)
})

void test('the packaged app refuses to start without the lease table', async (t) => {
  const kysely = await storage(t, false)
  await assert.rejects(
    assertDurableStorage({ workflowService: saved(kysely), kysely }, true),
    refused,
  )
})

void test('the packaged app starts when workflows and leases are saved', async (t) => {
  const kysely = await storage(t, true)
  await assert.doesNotReject(assertDurableStorage({ workflowService: saved(kysely), kysely }, true))
})

void test('development may keep workflows in memory', async (t) => {
  const kysely = await storage(t, false)
  await assert.doesNotReject(
    assertDurableStorage({ workflowService: new InMemoryWorkflowService(), kysely }, false),
  )
})

void test('a program that holds the database is waited for, and a killed one loses nothing', async (t) => {
  const file = scratchFile('.db')
  const app = await freshDatabase(file)
  t.after(() => app.destroy())
  const warnings: string[] = []
  await shareDatabase(app, { warn: (message) => void warnings.push(message) })
  const save = (key: string) =>
    app.insertInto('jobApplierRunKeys').values({ runKey: key, runId: key }).execute()
  // The wait stops this process, so the other one has to be a real one.
  const other = async (code: string) => {
    const open = `const db = new (require('bun:sqlite').Database)(${JSON.stringify(file)});`
    const child = spawn(process.execPath, ['--no-env-file', '-e', open + code])
    t.after(() => child.kill('SIGKILL'))
    await once(child.stdout, 'data')
    return child
  }
  const insert = (key: string) =>
    `db.exec("insert into job_applier_run_keys(run_key,run_id) values('${key}','${key}')")`
  await other(`db.exec('begin'); db.query('select * from job_applier_run_keys').all();
    console.log('reads'); setInterval(() => {}, 1000)`)
  await save('beside a reader')
  await other(`db.exec('begin immediate'); ${insert('by a writer')}; console.log('writes');
    setTimeout(() => db.exec('commit'), 200)`)
  await save('after a writer')
  // What it saved is only in the log beside the file when it is killed.
  const killed = await other(
    `${insert('killed')}; console.log('saved'); setInterval(() => {}, 1000)`,
  )
  killed.kill('SIGKILL')
  await once(killed, 'exit')
  const next = openDatabase(file)
  t.after(() => next.destroy())
  await shareDatabase(next, { warn: (message) => void warnings.push(message) })
  const saved = await next
    .selectFrom('jobApplierRunKeys')
    .select('runKey')
    .orderBy('runKey')
    .execute()
  const keys = saved.map(({ runKey }) => runKey)
  assert.deepEqual(keys, ['after a writer', 'beside a reader', 'by a writer', 'killed'])
  assert.deepEqual(warnings, [])
})
