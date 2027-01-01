import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { KyselyLeaseService } from '@pikku/kysely'
import { runScheduledTask } from '#pikku/scheduler'
import {
  HELD,
  beginWork,
  holdForUpdate,
  isPaused,
  pauseState,
  releaseUpdate,
  resumeHeldRuns,
  setPersonPause,
  workInProgress,
} from '../../src/job-applier/pause.js'
import { claimNotices, menuState } from '../../src/job-applier/notify.js'
import {
  claimAssistantTask,
  listAssistantTasks,
  waitForAssistantTasks,
} from '../../src/functions/assistant/tasks.function.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { bindTo } from '../lib/fixtures/assistant-server.js'
import { setup } from '../lib/fixtures/harness.js'

const claim = 'claimAssistantTurn'
const turn = 'startAssistantTurn'
const choose = 'chooseTurnAssistant'
const every = [
  claim,
  choose,
  turn,
  'checkAssistantTurn',
  'checkUsageLimit',
  'settleAssistantTurn',
  'publishCodexOutcome',
]

// Other files may have run in this process before, and a step that never ended there, as in a killed
// app, still counts. So each test counts from what it found.
let found = 0
beforeEach(() => void (found = workInProgress()))
const working = () => workInProgress() - found

function recorder() {
  const calls: string[] = []
  const during: Record<string, () => Promise<void>> = {}
  const call = async (name: string) => {
    calls.push(name)
    await during[name]?.()
    return name === claim ? { turn: 'mine', attempt: 1 } : { state: 'done', done: true }
  }
  return { calls, during, call }
}

void test('a run started while paused is held before its first step, then runs once', async (t) => {
  const { calls, call } = recorder()
  const { services, start, settled } = await setup(t, call)
  const runs = services.workflowRunService
  await setPersonPause(services, true)
  const { runId } = await start()
  await settled()
  assert.deepEqual(calls, [])
  const held = await runs.getRun(runId)
  assert.equal(held?.status, 'suspended')
  assert.equal(held?.error?.code, HELD)
  // Nothing was claimed, so the step that must not repeat still has its one attempt.
  assert.deepEqual(await runs.getRunSteps(runId), [])

  await setPersonPause(services, false)
  await settled()
  assert.deepEqual(calls, every)
  assert.equal((await runs.getRun(runId))?.status, 'completed')
})

void test('a step in progress finishes, and the next one waits', async (t) => {
  const { calls, during, call } = recorder()
  const { services, start, settled } = await setup(t, call)
  let counted = 0
  during[turn] = async () => {
    await setPersonPause(services, true)
    counted = working()
  }
  const { runId } = await start()
  await settled()
  assert.equal(counted, 1)
  assert.equal(working(), 0)
  assert.deepEqual(calls, [claim, choose, turn])
  const steps = await services.workflowRunService.getRunSteps(runId)
  assert.deepEqual(
    steps.map((step) => step.status),
    ['succeeded', 'succeeded', 'succeeded'],
  )
  await setPersonPause(services, false)
  await settled()
  assert.deepEqual(calls, every)
})

void test('held work survives a restart and starts again on a later schedule', async (t) => {
  const { calls, call } = recorder()
  const { kysely, start, settled, reopen } = await setup(t, call)
  await holdForUpdate({ kysely })
  await start()
  await settled()
  // The process ends here. A new one starts knowing only what the database holds.
  await reopen()
  await runScheduledTask({ name: 'startSavedRequests' }).catch(() => {})
  await settled()
  assert.deepEqual(calls, [])

  // Nobody lifts the hold: the Mac app died. It lapses, and the next schedule wakes the run.
  await kysely
    .updateTable('pikkuLease')
    .set({ expiresAt: 0 as never })
    .execute()
  assert.equal(await isPaused({ kysely }), false)
  await runScheduledTask({ name: 'startSavedRequests' }).catch(() => {})
  await settled()
  assert.deepEqual(calls, every)
})

void test('a run saved as held just after Pause was lifted is found by the next schedule', async (t) => {
  const { calls, call } = recorder()
  const { services, start, settled } = await setup(t, call)
  await setPersonPause(services, true)
  const save = services.workflowService.updateRunStatus.bind(services.workflowService)
  let lifted = false
  t.mock.method(
    services.workflowService,
    'updateRunStatus',
    async (...args: Parameters<typeof save>) => {
      if (args[1] === 'suspended' && !lifted) {
        lifted = true
        await setPersonPause(services, false)
      }
      return save(...args)
    },
  )
  await start()
  await settled()
  assert.equal(lifted, true)
  assert.deepEqual(calls, [])
  await runScheduledTask({ name: 'startSavedRequests' }).catch(() => {})
  await settled()
  assert.deepEqual(calls, every)
})

void test('a schedule is skipped while paused and runs again afterwards', async (t) => {
  const { call } = recorder()
  const { services } = await setup(t, call)
  await setPersonPause(services, true)
  await assert.rejects(runScheduledTask({ name: 'startSavedRequests' }), /Work is paused/)
  assert.equal(working(), 0)
  await setPersonPause(services, false)
  await runScheduledTask({ name: 'startSavedRequests' }).catch((error: unknown) =>
    assert.doesNotMatch(String(error), /Work is paused/),
  )
  assert.equal(working(), 0)
})

void test('an update lifts its own hold and never the person’s Pause', async (t) => {
  const { calls, call } = recorder()
  const { services, start, settled } = await setup(t, call)
  await setPersonPause(services, true)
  assert.equal(await holdForUpdate(services), true)
  // Renewed every few seconds while the update waits.
  assert.equal(await holdForUpdate(services), true)
  assert.deepEqual(await pauseState(services), { person: true, update: true })
  await start()
  await releaseUpdate(services)
  await settled()
  assert.deepEqual(await pauseState(services), { person: true, update: false })
  assert.deepEqual(calls, [])
  await holdForUpdate(services)
  await setPersonPause(services, false)
  await settled()
  assert.deepEqual(calls, [])
  await releaseUpdate(services)
  await settled()
  assert.deepEqual(calls, every)
})

void test('whoever pauses then counts sees every step that was let through', async (t) => {
  const { calls, call } = recorder()
  const { services, start, settled } = await setup(t, call)
  // The update pauses at the worst moment: a step has just read that nothing is paused.
  let pause: (() => Promise<void>) | undefined
  const look = KyselyLeaseService.prototype.get
  t.mock.method(
    KyselyLeaseService.prototype,
    'get',
    async function (this: KyselyLeaseService, ...key: Parameters<typeof look>) {
      const lease = await look.apply(this, key)
      if (calls.length === round) await pause?.()
      return lease
    },
  )
  let round = 0
  for (; round < every.length; round++) {
    calls.length = 0
    let counted = 0
    pause = async () => {
      pause = undefined
      await holdForUpdate(services)
      counted = working()
    }
    await start(undefined, {
      jobId: String(round),
      requestId: `00000000-0000-4000-8000-${String(round).padStart(12, '0')}`,
    })
    await settled()
    assert.equal(counted, 1, `round ${round}: the step was let through and not counted`)
    assert.deepEqual(calls, every.slice(0, round + 1), 'and none after it')
    await releaseUpdate(services)
    await settled()
    assert.deepEqual(calls, every)
  }
})

void test('only runs held by Pause are woken', async (t) => {
  const { calls, call } = recorder()
  const { services, start, settled } = await setup(t, call)
  const { runId } = await start()
  await settled()
  calls.length = 0
  await services.workflowService.updateRunStatus(runId, 'suspended', undefined, {
    message: 'Waiting for the person',
    code: 'SOMETHING_ELSE',
  } as never)
  await resumeHeldRuns(services)
  await settled()
  assert.deepEqual(calls, [])
  assert.equal((await services.workflowRunService.getRun(runId))?.status, 'suspended')
})

void test('work is counted once however often it is ended', () => {
  const done = beginWork()
  assert.equal(working(), 1)
  done()
  done()
  assert.equal(working(), 0)
})

void test('an assistant finds nothing to claim while paused, and the task keeps waiting', async (t) => {
  const { services } = await setup(t, async () => ({}))
  const taskId = '00000000-0000-4000-8000-000000000007'
  await taskQueue(services.kysely).offer({
    taskId,
    provider: 'claude',
    kind: 'text',
    prompt: 'Synthetic prompt',
    schema: {},
    deadlineMs: Date.now() + 60_000,
  })
  const session = randomUUID()
  await bindTo(services.kysely, 'claude', { thread: session })
  const ask = async () => {
    const wire = {} as never
    const from = services as never
    const list = await listAssistantTasks.func(from, {}, wire)
    const wait = await waitForAssistantTasks.func(from, { session, repeat: false, waitMs: 0 }, wire)
    const taken = await claimAssistantTask.func(from, { taskId, sessionId: 'one' }, wire)
    return {
      listed: list?.tasks.length,
      waiting: wait?.waiting,
      claimed: Boolean(taken?.claim),
    }
  }
  await setPersonPause(services, true)
  assert.deepEqual(await ask(), { listed: 0, waiting: 0, claimed: false })
  // The menu bar is told the same: paused, with one task waiting.
  assert.deepEqual(await menuState(services.kysely), { working: found, waiting: 1, paused: true })
  await setPersonPause(services, false)
  assert.deepEqual(await ask(), { listed: 1, waiting: 1, claimed: true })
  assert.deepEqual(await menuState(services.kysely), { working: found, waiting: 1, paused: false })
})

void test('an item is claimed for a notification once, shown or not', async (t) => {
  const { services } = await setup(t, async () => ({}))
  const db = services.kysely
  assert.deepEqual(await claimNotices(db, [], true), { keys: [] })
  assert.deepEqual(await claimNotices(db, ['submit:a', 'submit:a', 'mail:b'], true, 1000), {
    keys: ['submit:a', 'mail:b'],
  })
  // The window was in front for `quiet:c`. It is settled too and never shown later.
  assert.deepEqual(await claimNotices(db, ['mail:b', 'quiet:c'], false, 2000), {
    keys: ['quiet:c'],
  })
  assert.deepEqual(await claimNotices(db, ['submit:a', 'mail:b', 'quiet:c'], true, 3000), {
    keys: [],
  })
  assert.deepEqual(
    await db.selectFrom('jobApplierNotifyReceipts').selectAll().orderBy('decidedMs').execute(),
    [
      { itemKey: 'submit:a', shown: 1, decidedMs: 1000 },
      { itemKey: 'mail:b', shown: 1, decidedMs: 1000 },
      { itemKey: 'quiet:c', shown: 0, decidedMs: 2000 },
    ],
  )
})
