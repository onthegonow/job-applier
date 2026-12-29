// The run that finds and reads people for Role examples, in the real app with a stand-in assistant.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { readOwnProfile, readStudy } from '../../src/job-applier/peer-study.js'
import type { TaskError, TaskRequest } from '../../src/providers/contract.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { storedTask } from '../../src/providers/stored-task.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import {
  ownFound,
  peerComments,
  peerRead,
  peerRole,
  peersFound,
  seedPeers,
} from '../lib/fixtures/areas/peers.js'
import { localApp, until } from '../lib/fixtures/local-app.js'

type Reply = object | { error: TaskError }
const messages = {} as Record<TaskError['code'], string>
const people = { people: peersFound }
const own = { profile: peerRead(ownFound) }
const advice = {
  linkedin: [
    {
      ...{ section: 'about', source: 'research', text: 'Say which role you hold now.' },
      ...{ current: null, options: [], recommended: null, examples: [1, 2] },
    },
  ],
  resume: [],
}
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
      const { browser } = request
      const task = { taskId, runId, deadlineMs, kind, browser, provider: 'stand-in' }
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
  const host = await study(t, [
    ...[{ error: quota }, people, first, second, own],
    ...[peerComments(4), advice],
  ])
  const id = await host.begin()
  const { study: done, profiles: kept, ownProfile, suggestions } = await host.ended(id)
  assert.deepEqual([done.state, done.problem, ownProfile], ['ready', null, true])
  assert.deepEqual(done.counts, { found: 5, read: 4, up: 0, down: 0, picked: 3 })
  assert.deepEqual(
    kept.map(({ readState, agentPick }) => [readState, agentPick]),
    [...[1, 1, 1].map((pick) => ['read', pick]), ['unreadable', null], ['read', -1]],
  )
  // The comparison follows by itself, from the assistant's picks alone.
  assert.deepEqual([done.commentState, done.learnState], ['done', 'done'])
  assert.deepEqual(
    suggestions.map(({ support }) => support),
    [2],
  )
  assert.equal(kept[0].about.length, 3000)
  assert.deepEqual(kept[1], {
    ...{ ...peerRead(peersFound[1]), readState: 'read', vote: 0, note: '' },
    ...{ agentPick: 1, agentComment: 'Its headline names the role.' },
  })
  assert.deepEqual(await readOwnProfile(host.db, id), own.profile)
  // Each task only reads, and a batch names no one else.
  assert.deepEqual(
    host.asked.map(({ capability }) => capability),
    [...Array<string>(5).fill('browser.read'), 'text', 'text'],
  )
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
    peerComments(5),
  ])
  const id = await host.begin()
  const stopped = (await host.ended(id)).study
  assert.deepEqual([stopped.state, stopped.problem], ['needs_person', 'limit'])
  assert.deepEqual([stopped.counts.read, host.asked.length], [3, 3], 'nothing is asked after it')
  assert.equal(await host.begin(), id)
  const { study: done, ownProfile } = await host.ended(id)
  assert.deepEqual([done.state, done.counts.read, ownProfile], ['ready', 5, false])
  // Without the person's own profile and résumé there is nothing to compare the picks with.
  assert.deepEqual([done.learnState, done.problem], ['failed', 'nothing_to_compare'])
  assert.equal(host.asked.length, 6)
})

void test('a save that is cut off by a crash runs again and changes nothing', async (t) => {
  let died: Promise<void> | undefined
  const script = [people, profiles(0, 1), profiles(3, 4), own, peerComments(5), advice]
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
  assert.deepEqual(kept.map(({ readState }) => readState).sort(), [
    'read',
    'read',
    'read',
    'read',
    'unreadable',
  ])
  assert.equal(host.asked.length, 6, 'no answer is asked for twice')
})

void test('a study goes on after a crash at any point, and asks for nothing twice', async (t) => {
  const host = await study(t, [
    ...[people, profiles(0, 1, 2), profiles(3, 4), own],
    ...[peerComments(5), advice],
  ])
  const { db } = host
  const crashes = async (
    died: Promise<void>,
    from: () => Promise<unknown> = () => host.start(),
  ) => {
    // A request that the crash cuts off never answers.
    void from().catch(() => {})
    await until('the crash', () => died.then(() => true))
    await host.kill()
  }
  // A step without a retry ends its run, which Pikku finds only after the check at launch. The
  // schedule comes by a minute later.
  const minuteLater = async () => {
    await host.start()
    await until('the cut off run to end', async () => {
      const runs = db.selectFrom('workflowRuns').select('workflowRunId')
      return !(await runs.where('status', '=', 'running').execute()).length
    })
    await host.schedule('recoverPeerStudies')
  }
  // A work that was saved and never started, a step without a retry, and a save that is repeated.
  await crashes(host.dieStarting('studyRolePeers'), host.begin)
  await crashes(host.dieStarting('commentOnPeers'))
  await crashes(host.dieAt('pickTextProvider', 'before'))
  await crashes(host.dieAt('savePeerComments', 'after'), minuteLater)
  await crashes(host.dieStarting('learnFromPeers'))
  await crashes(host.dieAt('pickTextProvider', 'before'))
  await crashes(host.dieAt('savePeerLearning', 'after'), minuteLater)
  await host.start()
  const [{ id }] = await db.selectFrom('jobApplierPeerStudies').select('id').execute()
  const { study: done, suggestions } = await host.ended(id)
  assert.deepEqual([done.state, done.commentState, done.learnState], ['ready', 'done', 'done'])
  assert.deepEqual([done.counts.read, suggestions.length], [5, 1])
  assert.equal(host.asked.length, 6)
  await host.schedule('recoverPeerStudies')
  assert.equal((await host.ended(id)).study.learnState, 'done')
  assert.equal(host.asked.length, 6, 'a finished study is left alone')
})

void test('a changed vote compares again, and keeps the votes and answers', async (t) => {
  const host = await study(t, [advice, advice])
  const { db } = host
  const id = await seedPeers(db)
  const before = await readStudy(db, id)
  const [answered] = before.suggestions
  await host.post('/peers/decide', { id: answered.id, choice: 'own', ownText: 'Mine' })
  const undecided = before.profiles.find(({ vote }) => !vote)!
  // The app dies once the vote is saved. The next start finds that a comparison is due.
  const died = host.dieStarting('learnFromPeers')
  void host.request('POST', '/peers/vote', { studyId: id, url: undecided.url, vote: 1 })
  await until('the crash', () => died.then(() => true))
  await host.kill()
  assert.equal((await readStudy(db, id)).study.learnState, 'running')
  await host.start()
  const { study: done, profiles: kept, suggestions } = await host.ended(id)
  assert.deepEqual([done.learnState, done.counts.up, host.asked.length], ['done', 6, 1])
  assert.equal(kept.filter(({ note }) => note).length, 1)
  assert.deepEqual(
    suggestions.map(({ text }) => text).sort(),
    [answered.text, advice.linkedin[0].text].sort(),
  )
  // The same vote once more changes nothing, so nothing is asked.
  await host.post('/peers/vote', { studyId: id, url: undecided.url, vote: 1 })
  await host.ended(id)
  assert.equal(host.asked.length, 1)
})

void test('a sign-in that ended moves the reading to the person’s browser, and back once it is there', async (t) => {
  const signIn = { blocked: 'signIn' }
  let died: Promise<void> | undefined
  const script = [
    ...[people, signIn, profiles(0, 1, 2), signIn, profiles(3, 4), own],
    ...[peerComments(5), advice],
  ]
  const host = await study(t, script, (count) => {
    // The app dies once the reading was asked for in the other browser, before Pikku knows it.
    if (count === 2) died = host.dieAt('askInReadyBrowser', 'after')
  })
  const { backgroundBrowser } = host.services()
  await backgroundBrowser.choose('background')
  await backgroundBrowser.record('signed_in')
  const id = await host.begin()
  await until('the crash', () => died?.then(() => true))
  await host.lapse()
  await host.start()
  const used = () => host.asked.flatMap(({ browser }) => browser?.use ?? [])
  // The next batch meets a sign-in page there too, so the run waits for the person.
  const news = () =>
    host.db.selectFrom('jobApplierEvents').selectAll().where('kind', '=', 'browserFallback')
  await until('both to be told', async () => (await news().execute()).length === 2)
  assert.deepEqual(used(), ['background', 'background', 'person', 'person'])
  const [first, second] = await news().orderBy('sequence').execute()
  assert.match(first.summary, /signed out of LinkedIn.*goes on in the person’s own browser/)
  assert.match(second.summary, /signed out of LinkedIn too, so that work waits/)
  const setup = await host.post('/browser/setup', {})
  assert.deepEqual([setup.linkedin, setup.personProblem], ['signed_out', 'signed_out'])
  const { items } = await host.post('/editor/actions', {})
  assert.ok(items.some(({ kind }: { kind: string }) => kind === 'browserNone'))
  const { waitsFor } = await readStudy(host.db, id)
  assert.equal(waitsFor, 'signIn')
  // The person signs in, and the work goes on where they chose.
  await host.services().backgroundBrowser.record('signed_in')
  const { study: done, ownProfile } = await host.ended(id)
  assert.deepEqual([done.state, done.counts.read, ownProfile], ['ready', 5, true])
  assert.deepEqual(used().slice(4), ['background', 'background'])
  assert.equal((await news().execute()).length, 2, 'each expiry is told once')
  const rows = await host.db.selectFrom('jobApplierAssistantTasks').select('request').execute()
  assert.ok(rows.every(({ request }) => request === null))
})
