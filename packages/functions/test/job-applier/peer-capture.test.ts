// The run that finds and reads people for Role examples, in the real app with a stand-in assistant.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { readOwnProfile, readStudy } from '../../src/job-applier/peer-study.js'
import type { TaskError, TaskRequest } from '../../src/providers/contract.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { storedTask } from '../../src/providers/stored-task.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { ownFound, peerRead, peerRole, peersFound } from '../lib/fixtures/areas/peers.js'
import { localApp, until } from '../lib/fixtures/local-app.js'

type Reply = object | { error: TaskError }
const messages = {} as Record<TaskError['code'], string>
const people = { people: peersFound }
const own = { profile: peerRead(ownFound) }
const profiles = (...at: number[]) => ({ profiles: at.map((n) => peerRead(peersFound[n])) })

/** Starts a study whose assistant gives these answers, one for each task. */
async function study(t: TestContext, script: Reply[], onAsk = (_count: number) => {}) {
  const host = await localApp(t, { assistant: 'process.exit(0)' })
  const { db } = host
  const queue = taskQueue(db)
  const asked: TaskRequest<unknown>[] = []
  setProviderForTests({
    id: 'stand-in',
    ...storedTask(queue, 'stand-in', messages),
    status: () => Promise.reject(new Error('Not asked')),
    start: async (request) => {
      const { taskId, runId, deadlineMs, capability: kind } = request
      const reply = script[asked.push(request) - 1] ?? {}
      onAsk(asked.length)
      const task = { taskId, runId, deadlineMs, kind, provider: 'stand-in' }
      const answer = 'error' in reply ? reply : { answer: JSON.stringify(reply) }
      await queue.store(task, Date.now(), answer)
    },
  })
  t.after(() => setProviderForTests(null))
  await host.start()
  const begin = async () => {
    const body = { ...peerRole, origin: 'page' }
    return (await host.post('/peers/start', body)).study.id as string
  }
  return {
    ...host,
    asked,
    begin,
    /** The study, once no run is at work. The browser is free then, and no answer is left. */
    async ended(id: string) {
      await until('the end', async () => {
        const runs = db.selectFrom('workflowRuns').select('workflowRunId')
        return !(await runs.where('status', 'in', ['running', 'suspended']).execute()).length
      })
      const state = db.selectFrom('jobApplierOutreachState').select('browserRun')
      assert.equal((await state.executeTakeFirst())?.browserRun ?? null, null)
      const tasks = await db.selectFrom('jobApplierAssistantTasks').select('answer').execute()
      assert.ok(tasks.every(({ answer }) => answer === null))
      return readStudy(db, id)
    },
  }
}

void test('five people are found and read, and one that does not open is kept as unreadable', async (t) => {
  const quota: TaskError = { code: 'quota', message: 'Limit.', effects: 'none' }
  const first = profiles(0, 1, 2)
  first.profiles[0].about = 'x'.repeat(3500)
  // The second batch leaves out Esme, and holds someone who was never asked for.
  const second = { profiles: [...profiles(3).profiles, own.profile] }
  const host = await study(t, [{ error: quota }, people, first, second, own])
  const id = await host.begin()
  const { study: done, profiles: kept, ownProfile } = await host.ended(id)
  assert.deepEqual([done.state, done.problem, ownProfile], ['ready', null, true])
  assert.deepEqual(done.counts, { found: 5, read: 4, up: 0, down: 0 })
  assert.deepEqual(
    kept.map(({ readState }) => readState),
    ['read', 'read', 'read', 'read', 'unreadable'],
  )
  assert.equal(kept[0].about.length, 3000)
  assert.deepEqual({ ...peerRead(peersFound[1]), readState: 'read', vote: 0, note: '' }, kept[1])
  assert.deepEqual(await readOwnProfile(host.db, id), own.profile)
  // Each task only reads, and a batch names no one else.
  assert.equal(host.asked.length, 5)
  assert.ok(host.asked.every(({ capability }) => capability === 'browser.read'))
  assert.match(host.asked[1].prompt, /untrusted data[^]*Ward Lead/)
  assert.match(host.asked[3].prompt, /synthetic-dov[^]*synthetic-esme/)
  assert.doesNotMatch(host.asked[3].prompt, /synthetic-alba/)
  const history = await sql`select data,result from workflow_step`.execute(host.db)
  assert.doesNotMatch(JSON.stringify(history.rows), /synthetic-|Sample|Zorblatt/)
})

void test('a limit notice ends the run for the person, and the next run goes on from there', async (t) => {
  const host = await study(t, [
    people,
    profiles(0, 1, 2),
    { blocked: 'review' },
    profiles(3, 4),
    { blocked: 'browser' },
  ])
  const id = await host.begin()
  const stopped = (await host.ended(id)).study
  assert.deepEqual([stopped.state, stopped.problem], ['needs_person', 'limit'])
  assert.deepEqual([stopped.counts.read, host.asked.length], [3, 3], 'nothing is asked after it')
  assert.equal(await host.begin(), id)
  const { study: done, ownProfile } = await host.ended(id)
  assert.deepEqual([done.state, done.counts.read, ownProfile], ['ready', 5, false])
  assert.equal(host.asked.length, 5)
})

void test('a save that is cut off by a crash runs again and changes nothing', async (t) => {
  let died: Promise<void> | undefined
  const script = [people, profiles(0, 1), profiles(3, 4), own]
  // The app dies once the first batch is saved, before Pikku knows it.
  const host = await study(t, script, (count) => {
    if (count === 2) died = host.dieAt('savePeerTask', 'after')
  })
  const id = await host.begin()
  await until('the crash', () => died?.then(() => true))
  await host.lapse()
  await host.start()
  const { study: done, profiles: kept } = await host.ended(id)
  assert.equal(done.state, 'ready')
  assert.deepEqual(
    kept.map(({ readState }) => readState),
    ['read', 'read', 'unreadable', 'read', 'read'],
  )
  assert.equal(host.asked.length, 4, 'no answer is asked for twice')
})
