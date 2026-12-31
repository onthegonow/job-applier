// Outreach with both kinds of assistant: one that finishes inside the step that asks it, and one
// that collects its task and calls the app while it works. The app and the worker are stopped at
// every moment of a send. Whatever happens, a message is sent at most once.
// `kill-restart.test.ts` kills the real server once.
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'kysely'
import { z } from 'zod'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import {
  noCall,
  type Provider,
  type TaskError,
  type TaskRequest,
} from '../../src/providers/contract.js'
import { searchesPeople, sweepPhotos } from '../../src/job-applier/outreach-photos.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { storedTask } from '../../src/providers/stored-task.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { answerStep, type StepCall } from '../../src/providers/task-steps.js'
import { standInBrowser } from './fixtures/stand-in-browser.js'
import { account, lead, person, send, type Moment } from '../lib/fixtures/areas/outreach.js'
import { localApp, until } from '../lib/fixtures/local-app.js'

type Request = TaskRequest<unknown>
const messages = Object.fromEntries(
  ['timeout', 'cancelled', 'invalid_output', 'interrupted', 'unknown_outcome'].map((c) => [c, c]),
) as Record<TaskError['code'], string>

async function app(t: TestContext, boards: object) {
  // The stand-in program is never asked anything. It only makes an assistant look installed.
  const host = await localApp(t, { synthetic: true, assistant: 'process.exit(0)' })
  const { root, db } = host
  // LinkedIn was just looked at, so only messages are asked for.
  const looked = Object.entries(boards).map(([id, b]) => [id, { checked: Date.now(), ...b }])
  const queueFile = { boards: Object.fromEntries(looked), deadline: 1 }
  writeFileSync(join(root, 'local/outreach/queue.json'), JSON.stringify(queueFile))
  // Outreach only goes to applications that were submitted.
  await sql`update job_applier_applications
    set data_json=json_set(data_json,'$.applied','2026-01-01','$.status','Applied')`.execute(db)
  const queue = taskQueue(db)
  const asked: Request[] = []
  const use = (start: (request: Request) => Promise<void>) => {
    const provider: Provider = {
      id: 'stand-in',
      ...storedTask(queue, 'stand-in', messages),
      status: () => Promise.reject(new Error('Not asked')),
      start: async (request) => {
        // Sorting approved notes and drafting are runs of their own, which no test here answers.
        if (request.capability === 'text') {
          const error = {
            code: 'unavailable',
            message: 'Nobody answers.',
            effects: 'none',
          } as const
          await queue.store(stored(request), Date.now(), { error })
          return
        }
        asked.push(request)
        await start(request)
      },
    }
    setProviderForTests(provider)
  }
  t.after(() => setProviderForTests(null))
  const stored = ({ taskId, runId, capability: kind, deadlineMs, browser }: Request) => ({
    taskId,
    runId,
    kind,
    deadlineMs,
    browser,
    once: kind === 'browser.act',
    provider: 'stand-in',
  })
  const services = { kysely: db, catalogSheets: localSheetStore(db) }
  return {
    ...host,
    asked,
    queue,
    /** An assistant whose whole turn happens inside the step. */
    finishes: (work: (request: Request) => Promise<string>) =>
      use(async (request) =>
        queue.store(stored(request), Date.now(), { answer: await work(request) }),
      ),
    /** The same, for a turn that may also fail. A send is recorded before it begins. */
    ends: (work: (request: Request) => Promise<{ answer: string } | { error: TaskError }>) =>
      use(async (request) => {
        await queue.begin(stored(request))
        await queue.store(stored(request), Date.now(), await work(request))
      }),
    /** An assistant that collects its tasks later. */
    collects: () =>
      use((request) =>
        queue.offer({
          ...stored(request),
          prompt: request.prompt,
          schema: z.toJSONSchema(request.schema, { io: 'input', unrepresentable: 'any' }),
        }),
      ),
    /** A collected task as its worker has it: each call is a request of its own. */
    async claim() {
      const [{ taskId }] = await until('a task', async () => {
        const waiting = await queue.waiting()
        return waiting.length > 0 && waiting
      })
      const claim = await queue.claim(taskId, 'worker')
      assert.ok(claim)
      const { steps } = asked.find((request) => request.taskId === taskId)!
      // Only what can be saved survives between two calls.
      const saved = steps && JSON.stringify(steps.context)
      return {
        prompt: claim.prompt,
        step: (call: StepCall) =>
          answerStep(services, { handler: 'outreach', context: JSON.parse(saved!) }, call),
        submit: (answer: object) => queue.submit(taskId, claim.claimToken, JSON.stringify(answer)),
        /** A single-claim task whose worker is gone ends like this. */
        lose: () =>
          queue.store(stored(asked.find((r) => r.taskId === taskId)!), Date.now(), {
            error: { code: 'unknown_outcome', message: 'Lost.', effects: 'possible' },
          }),
      }
    },
    /** Runs the five-minute schedule now. */
    check: () => host.schedule('monitorOutreach'),
    /** The 15 seconds in which an approval can still be cancelled have passed. */
    windowPassed: () =>
      sql`update job_applier_outreach_leads set approved_at=approved_at-15000`.execute(db),
    runs: async () =>
      db
        .selectFrom('workflowRuns')
        .select(['workflowRunId', 'status'])
        .where('workflow', '=', 'linkedinOutreach')
        .orderBy('createdAt')
        .execute(),
    settled: async () =>
      (await host.runs.listRuns({ workflowName: 'linkedinOutreach', status: 'running' })).length ===
      0,
    state: async (name: string) =>
      (
        await db
          .selectFrom('jobApplierOutreachLeads')
          .select('state')
          .where('profile', '=', person(name))
          .executeTakeFirst()
      )?.state,
    browser: async () =>
      (await db.selectFrom('jobApplierOutreachState').select('browserRun').executeTakeFirst())
        ?.browserRun,
    failures: async () =>
      (
        await db
          .selectFrom('jobApplierEvents')
          .select('eventKey')
          .where('kind', '=', 'outreachFailure')
          .execute()
      ).length,
    outreach: (body: object) => host.post('/editor/outreach', body),
  }
}
const approval = (jobId: string, l: ReturnType<typeof lead>) => ({
  jobId,
  action: 'approve',
  id: l.id,
  revision: l.revision,
  text: l.text,
})
const never = () => new Promise<never>(() => {})

const endOf = (moment: Moment) => (moment === 'opened' ? 'blocked' : 'uncertain')
// Either way, only what the row says decides the end: queued, or claimed for sending. So each
// moment after the claim is tried in one of the two ways.
for (const moment of ['opened', 'claimed', 'sent'] as const)
  void test(`killed inside the step once the message is ${moment}: never sent again`, async (t) => {
    const a = lead('alex')
    const host = await app(t, { '42': { account, leads: [a] } })
    const sends: string[] = []
    let stopped = false
    host.finishes(async (request) => {
      await send(request.prompt, request.steps!.answer, sends, async (at) => {
        if (at !== moment) return
        stopped = true
        await never()
      })
      return '{}'
    })
    await host.start()
    await host.outreach(approval('42', a))
    await host.windowPassed()
    await until('stop at ' + moment, () => stopped)
    assert.equal(await host.state('alex'), moment === 'opened' ? 'queued' : 'sending')
    await host.kill()
    await host.start()
    // Pikku fails the run without reaching the workflow's catch. The next check settles it.
    await until('the lost run', async () => (await host.runs())[0].status === 'failed')
    await host.check()
    await until('the check', async () => (await host.runs()).length === 2 && host.settled())
    assert.equal(await host.state('alex'), endOf(moment))
    // A second restart and check still find nothing to repeat.
    await host.kill()
    await host.start()
    await host.check()
    await until('the second check', host.settled)
    assert.equal(host.asked.length, 1)
    assert.equal(sends.length, moment === 'sent' ? 1 : 0)
    assert.equal(await host.state('alex'), endOf(moment))
    assert.equal(await host.browser(), null)
  })

for (const moment of ['opened', 'verified'] as const)
  void test(`a worker that is lost once the message is ${moment}: never sent again`, async (t) => {
    const a = lead('alex')
    const host = await app(t, { '42': { account, leads: [a] } })
    host.collects()
    await host.start()
    await host.outreach(approval('42', a))
    await host.windowPassed()
    const worker = await host.claim()
    const sends: string[] = []
    await new Promise<void>((reached) => {
      void send(worker.prompt, worker.step, sends, async (at) => {
        if (at !== moment) return
        reached()
        await never()
      })
    })
    await worker.lose()
    await until('the end', async () => (await host.runs())[0].status === 'failed')
    assert.equal(await host.state('alex'), endOf(moment))
    assert.equal(await host.failures(), 1)
    assert.equal(await host.browser(), null)
    await host.check()
    await until('the check', host.settled)
    assert.equal(host.asked.length, 1)
    assert.equal(await host.state('alex'), endOf(moment))
  })

void test('a worker goes on through a restart between every two calls, and sends once', async (t) => {
  const a = lead('alex')
  const host = await app(t, { '42': { account, leads: [a] } })
  host.collects()
  await host.start()
  await host.outreach(approval('42', a))
  await host.windowPassed()
  const worker = await host.claim()
  assert.doesNotMatch(JSON.stringify(host.asked[0].steps!.context), /Hello|Example/)
  assert.equal(host.asked[0].capability, 'browser.act')
  const sends: string[] = []
  await send(worker.prompt, worker.step, sends, async () => {
    await host.kill()
    await host.start()
  })
  assert.equal((await worker.submit({})).result, 'accepted')
  await until('the end', host.settled)
  assert.deepEqual(sends, [person('alex') + ' Hello alex'])
  assert.equal(await host.state('alex'), 'sent')
  assert.deepEqual(
    (await host.runs()).map((run) => run.status),
    ['completed'],
  )
  assert.equal(host.asked.length, 1)
  // The text the worker had to type is nowhere in the run's history.
  const history = await sql`select data,result from workflow_step`.execute(host.db)
  assert.doesNotMatch(JSON.stringify(history.rows), /Hello alex/)
})

void test('a message taken back while its task waits is never released', async (t) => {
  const a = lead('alex')
  const host = await app(t, { '42': { account, leads: [a] } })
  host.collects()
  await host.start()
  const view = await host.outreach(approval('42', a))
  await host.windowPassed()
  const worker = await host.claim()
  const { revision } = view.leads[0]
  await host.outreach({ jobId: '42', action: 'cancel', id: a.id, revision })
  const sends: string[] = []
  await send(worker.prompt, worker.step, sends)
  await worker.submit({})
  await until('the end', host.settled)
  assert.deepEqual([sends, await host.state('alex')], [[], 'draft'])
})

void test('a worker gets no text once its run is over or its message was already released', async (t) => {
  const a = lead('alex')
  const host = await app(t, { '42': { account, leads: [a] } })
  host.collects()
  await host.start()
  await host.outreach(approval('42', a))
  await host.windowPassed()
  const worker = await host.claim()
  const sends: string[] = []
  // This run is asked about in the database only, so its status can be changed there.
  await host.crash()
  await host.db.updateTable('workflowRuns').set({ status: 'cancelled' }).execute()
  await send(worker.prompt, worker.step, sends)
  assert.equal(await host.state('alex'), 'queued')
  await host.db.updateTable('workflowRuns').set({ status: 'running' }).execute()
  const stop = { stop: true }
  assert.deepEqual(await worker.step({ name: 'outreach_checkpoint', input: {} }), stop)
  assert.deepEqual(await worker.step({ name: 'another_tool', input: {} }), stop)
  await send(worker.prompt, worker.step, sends)
  await send(worker.prompt, worker.step, sends)
  assert.equal(sends.length, 1)
})

for (const [answer, reason] of [
  [{ blocked: 'browser' }, 'LinkedIn outreach did not finish. Check Step 4 before retrying.'],
  [{}, undefined],
] as const)
  void test(`a worker that answers ${JSON.stringify(answer)} without sending leaves it blocked`, async (t) => {
    const a = lead('alex')
    const host = await app(t, { '42': { account, leads: [a] } })
    host.collects()
    await host.start()
    await host.outreach(approval('42', a))
    await host.windowPassed()
    await (await host.claim()).submit(answer)
    await until('the end', host.settled)
    assert.equal(await host.state('alex'), 'blocked')
    const event = await host.db
      .selectFrom('jobApplierEvents')
      .select('summary')
      .where('kind', '=', 'outreachFailure')
      .executeTakeFirst()
    assert.equal(event?.summary, reason)
  })

void test('two approvals share one browser session and each is sent once', async (t) => {
  const a = lead('alex')
  const b = lead('blake')
  const host = await app(t, { '42': { account, leads: [a] }, '43': { account, leads: [b] } })
  const sends: string[] = []
  let busy = 0
  host.finishes(async (request) => {
    assert.equal(++busy, 1)
    await send(request.prompt, request.steps!.answer, sends)
    busy--
    return '{}'
  })
  await host.start()
  await Promise.all([host.outreach(approval('42', a)), host.outreach(approval('43', b))])
  assert.equal(host.asked.length, 0)
  await host.windowPassed()
  await until('both runs', async () => {
    const all = await host.runs()
    return all.length === 2 && all.every((run) => run.status === 'completed')
  })
  assert.deepEqual(sends.sort(), [person('alex') + ' Hello alex', person('blake') + ' Hello blake'])
  assert.deepEqual([await host.state('alex'), await host.state('blake')], ['sent', 'sent'])
  assert.equal(await host.browser(), null)
})

const found = {
  account,
  leads: [
    {
      id: person('casey'),
      name: 'Casey',
      role: 'Recruiter',
      mutuals: null,
      connection: 'none',
      text: 'Hi Casey',
    },
  ],
}
// An assistant that answers inside the step finds them in the last search below.
void test('people are found by an assistant that collects its task, without photos', async (t) => {
  const host = await app(t, { '42': { account, leads: [] } })
  host.collects()
  await host.start()
  await host.outreach({ jobId: '42', action: 'find' })
  const worker = await host.claim()
  assert.equal((await host.outreach({ jobId: '42', action: 'read' })).busy, true)
  assert.equal((await worker.submit(found)).result, 'accepted')
  await until('the end', host.settled)
  const view = await host.outreach({ jobId: '42', action: 'read' })
  assert.deepEqual([view.busy, view.leads.length, view.leads[0].name], [false, 1, 'Casey'])
  assert.equal(host.asked[0].capability, 'browser.read')
  assert.doesNotMatch(host.asked[0].prompt, /cua|pageAssets|Brave|codex|claude|chatgpt/i)
  const { answer } = (await host.queue.read(host.asked[0].taskId))!
  assert.equal(answer, null)
})

void test('a photo is kept for its person, linked for the page and gone once removed', async (t) => {
  const search = {
    ...found,
    leads: [{ ...found.leads[0], mutuals: 1, mutualProfiles: [] as object[] }],
  }
  search.leads[0].mutualProfiles = [{ id: person('drew'), name: 'Drew' }]
  const host = await app(t, { '42': { account, leads: [lead('alex'), lead('blake')] } })
  const jpeg = (mark: string, size = 9) =>
    Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(size, mark)])
  // As a photo of 800 pixels can be, in the format that Chrome asks for first.
  const avif = Buffer.concat([
    Buffer.from([0, 0, 0, 28]),
    Buffer.from('ftypmif1\0\0\0\0mif1avif'),
    Buffer.alloc(300_000, 'b'),
  ])
  const shown = [
    { profile: person('Casey'), bytes: jpeg('c') },
    { profile: person('casey'), bytes: jpeg('later') },
    { profile: person('drew'), bytes: jpeg('d') },
    { profile: account, bytes: jpeg('me') },
    { profile: person('alex'), bytes: jpeg('big', 2_000_000) },
    { profile: person('alex'), bytes: Buffer.from('<svg> made up') },
    { profile: person('alex'), bytes: null },
    { profile: 'https://example.org/', bytes: jpeg('x') },
    { profile: person('blake'), bytes: avif },
  ]
  host.finishes(async (request) => {
    // The call of an assistant, through everything between it and the store.
    await request.steps!.answer({ name: 'browser_open', input: { url: person('casey') } })
    return JSON.stringify(search)
  })
  await host.start()
  const { backgroundBrowser } = host.services()
  await backgroundBrowser.choose('background')
  await backgroundBrowser.record('signed_in')
  t.mock.method(backgroundBrowser, 'open', async () => ({ url: person('casey'), text: '' }))
  t.mock.method(backgroundBrowser, 'portraits', async () => ({ found: shown, note: 'a note' }))
  t.mock.method(backgroundBrowser, 'notes', () => true)
  const find = async () => {
    const before = host.asked.length
    await host.outreach({ jobId: '42', action: 'find' })
    await until('the search', async () => host.asked.length > before && host.settled())
    const { leads } = await host.outreach({ jobId: '42', action: 'read' })
    return Object.fromEntries(leads.map((l: { name: string }) => [l.name, l]))
  }
  const files = () => host.services().content.listFilesByPrefix('files', 'outreach-photos/')
  const first = await find()
  assert.equal(first.alex.photo, undefined)
  assert.match(first.blake.photo, /^http.*\.avif/)
  // The log says what became of each one, and names nobody.
  const lines = host.output().match(/Outreach photos, .*/g)
  assert.deepEqual(lines, [
    'Outreach photos, a note; 4 saved, 1 there already, 1 too large (2000 kB), 1 of an unknown kind (3c7376673e206d6164652075), 1 without bytes, 1 without a usable profile address',
    'Outreach photos, search saved: 4 photos, 1 not used; without a photo: 1 of 3 leads, 0 of 1 shared contacts',
  ])
  const { photo } = await host.db
    .selectFrom('jobApplierOutreachLeads')
    .select('photo')
    .where('profile', '=', person('casey'))
    .executeTakeFirstOrThrow()
  // The row holds the key of a file. No address of LinkedIn is saved, and no name.
  assert.match(photo!, /^outreach-photos\/[\w-]+\/[0-9a-f]{64}\.jpg$/)
  assert.deepEqual(
    await host.services().content.readFileAsBuffer({ bucket: 'files', key: photo! }),
    jpeg('c'),
  )
  assert.match(first.Casey.photo, new RegExp('^http.*' + photo))
  assert.match(first.Casey.mutualProfiles[0].photo, /^http.*\.jpg/)
  assert.equal((await files()).length, 3)
  // A later search changes nothing, and leaves no second copy behind.
  const { Casey } = await find()
  assert.equal(Casey.photo.split('?')[0], first.Casey.photo.split('?')[0])
  assert.equal((await files()).length, 3)
  const { id, revision } = Casey
  await host.outreach({ jobId: '42', action: 'photo', id, revision })
  assert.equal((await files()).length, 2)
  const last = await find()
  assert.equal(last.Casey.photo, '')
  assert.ok(last.Casey.mutualProfiles[0].photo)
  assert.equal((await files()).length, 2)
  // Only a search for people takes photos, and nobody deletes them while its run goes on.
  const { content } = host.services()
  const works = (search: 'find' | 'monitor') =>
    host.db.updateTable('jobApplierOutreachBoards').set({ search, searchRun: 'live' }).execute()
  const key = 'outreach-photos/live/new.jpg'
  await content.writeFile({ bucket: 'files', key, stream: Readable.from([jpeg('n')]) })
  const sweep = () => sweepPhotos({ content, kysely: host.db, logger: { warn: assert.fail } })
  for (const search of ['find', 'monitor'] as const) {
    await works(search)
    assert.equal(await searchesPeople(host.db, 'live'), search === 'find')
    await sweep()
    assert.ok((await files()).includes(key))
  }
  await host.db.updateTable('jobApplierOutreachBoards').set({ searchRun: null }).execute()
  await sweep()
  assert.equal((await files()).length, 2)
})

void test('a failed search shows as failed and leaves no text behind', async (t) => {
  const host = await app(t, { '42': { account, leads: [lead('alex')] } })
  host.finishes(async () => '{"nothing":"usable"}')
  await host.start()
  assert.equal((await host.outreach({ jobId: '42', action: 'find' })).busy, true)
  await until('the failure', async () => (await host.runs())[0]?.status === 'failed')
  const view = (await host.outreach({ jobId: '42', action: 'read' })) as object
  assert.deepEqual({ ...view, leads: 0 }, { ...view, leads: 0, busy: false, error: 'response' })
  assert.equal(await host.failures(), 1)
  assert.equal(await host.browser(), null)
  assert.equal((await host.queue.read(host.asked[0].taskId))?.answer, null)
})

/** A run that an earlier version saved, about to do its one remaining step. */
async function oldRun(host: Awaited<ReturnType<typeof app>>, rpcName: string, input?: object) {
  const graph = {
    name: 'linkedinOutreach',
    pikkuFuncId: 'linkedinOutreach',
    source: 'dsl',
    graphHash: 'before',
    entryNodeIds: ['step'],
    nodes: {
      step: {
        nodeId: 'step',
        stepName: 'The step of an earlier version',
        rpcName,
        inputExpr: input ? ['obj', ...Object.entries(input)] : ['data'],
        options: { retries: 0 },
      },
    },
  }
  await sql`insert into workflow_versions(workflow_name,graph_hash,graph,source)
    values('linkedinOutreach','before',${JSON.stringify(graph)},'dsl')`.execute(host.db)
  await sql`insert into workflow_runs(workflow_run_id,workflow,status,input,graph_hash,wire,updated_at)
    values('old','linkedinOutreach','running','{"mode":"send"}','before','{}',1)`.execute(host.db)
}
const oldRunDone = (host: Awaited<ReturnType<typeof app>>) =>
  until('the old run', async () =>
    (await host.runs()).some((r) => r.workflowRunId === 'old' && r.status === 'completed'),
  )

void test('a run from before outreach had steps finishes and its approval is sent once', async (t) => {
  const host = await app(t, { '42': { account, leads: [lead('alex', 'queued')] } })
  const sends: string[] = []
  host.finishes(async (request) => {
    await send(request.prompt, request.steps!.answer, sends)
    return '{}'
  })
  await oldRun(host, 'runOutreachBatch')
  await host.start()
  await until('the message', async () => (await host.state('alex')) === 'sent')
  assert.deepEqual(sends, [person('alex') + ' Hello alex'])
  await oldRunDone(host)
})

void test('a send saved before the update goes to the next run and is sent once', async (t) => {
  const a = lead('alex', 'queued')
  const host = await app(t, { '42': { account, checked: Date.now(), leads: [a] } })
  host.collects()
  await host.start()
  await host.outreach({ jobId: '42', action: 'read' })
  await host.kill()
  await host.db.updateTable('jobApplierOutreachLeads').set({ runId: 'old' }).execute()
  const message = { runId: 'old', jobId: '42', id: a.id, revision: a.revision }
  await oldRun(host, 'sendOutreachMessage', message)
  await host.start()
  await oldRunDone(host)
  assert.deepEqual([host.asked.length, await host.state('alex')], [0, 'queued'])
  await host.check()
  const worker = await host.claim()
  const sends: string[] = []
  await send(worker.prompt, worker.step, sends)
  await worker.submit({})
  await until('the end', host.settled)
  assert.deepEqual([sends.length, await host.state('alex')], [1, 'sent'])
})

void test('a search saved before the update is done by the next run', async (t) => {
  const host = await app(t, { '42': { account, leads: [] } })
  host.finishes(async () => JSON.stringify(found))
  await host.start()
  await host.outreach({ jobId: '42', action: 'read' })
  await host.kill()
  await host.db
    .updateTable('jobApplierOutreachBoards')
    .set({ search: 'find', searchRun: 'old' })
    .execute()
  await oldRun(host, 'searchOutreachLeads', { runId: 'old', jobId: '42', search: 'find' })
  await host.start()
  await oldRunDone(host)
  assert.equal(host.asked.length, 0)
  await host.check()
  await until('the end', host.settled)
  assert.match(host.asked[0].prompt, /Find 2–5 relevant current employees/)
  const view = await host.outreach({ jobId: '42', action: 'read' })
  assert.deepEqual([view.busy, view.leads.length], [false, 1])
})

void test('in the background browser only the verified text is sent, and once', async (t) => {
  const a = lead('alex')
  const host = await app(t, { '42': { account, leads: [a] } })
  const services = { kysely: host.db, catalogSheets: localSheetStore(host.db) }
  let clicks: string[] = []
  host.finishes(async (request) => {
    const { call, did } = standInBrowser(services, 'outreach', request)
    clicks = did
    const press = (name: string) => call('browser_click', { ref: 1 }, { names: [name] })
    const set = (value: string) => call('browser_set', { ref: 1, value })
    assert.equal((await call('browser_open', { url: 'https://example.org/' })).blocked, 'tab')
    // Nothing is claimed yet, so nothing can be typed or sent.
    assert.ok((await set(a.text)).refused)
    assert.ok((await press('Send')).refused)
    await send(
      request.prompt,
      (step) => call(step.name, step.input),
      [],
      async (at) => {
        if (at === 'claimed') {
          assert.ok((await set(a.text + '!')).refused)
          assert.ok((await press('Send')).refused)
          assert.equal((await set(a.text)).exact, true)
        }
        // The app compares the box itself, so the worker's own readback counts for nothing.
        if (at !== 'verified') return
        assert.ok((await press('Send without a note')).refused)
        await press('Send')
        assert.ok((await press('Send')).refused)
      },
    )
    return '{}'
  })
  await host.start()
  await host.outreach(approval('42', a))
  await host.windowPassed()
  await until('the send', async () => (await host.state('alex')) === 'sent')
  assert.deepEqual(clicks, ['set ' + a.text, 'click Send'])
})

void test('a released message that no click can have sent is kept, and any other is uncertain', async (t) => {
  // What the worker clicks after the text is in the box, and whether the page spoiled the text.
  const cases = [
    { spoils: true, clicks: ['Send'], end: 'blocked' },
    { clicks: ['More'], end: 'blocked' },
    // Before the text is released, only a click that opens a menu is sure to have sent nothing.
    { clicks: ['More'], end: 'blocked', early: true },
    { clicks: ['Connect'], end: 'uncertain', early: true },
    { clicks: ['Unknown icon'], end: 'uncertain' },
    { clicks: ['Send'], end: 'uncertain' },
    { clicks: [], end: 'blocked', killed: true },
    { clicks: ['Send'], end: 'uncertain', killed: true },
    { clicks: [], end: 'uncertain', use: 'person' },
  ]
  const people = cases.map((_, i) => ({ ...lead('alex-' + i), text: 'Hi Alex,\n\nIt’s me.' }))
  const host = await app(t, { '42': { account, leads: people } })
  await host.start()
  for (const [i, { spoils, clicks, end, killed, early, use = 'background' }] of cases.entries()) {
    const a = people[i]
    const services = { kysely: host.db, catalogSheets: localSheetStore(host.db) }
    let reached = false
    host.finishes(async (request) => {
      await host.queue.begin({ ...request, kind: request.capability, provider: 'stand-in' })
      assert.equal(request.browser!.use, use)
      if (use === 'person') {
        await send(request.prompt, request.steps!.answer, [], async (at) => {
          if (at === 'claimed') throw new Error('stops')
        }).catch(() => {})
        return '{"blocked":"review"}'
      }
      // The real request is already bound to the app's browser. Its inner context is the message.
      const inner = (request.steps!.context as { inner: never }).inner
      const own = { ...request, steps: { ...request.steps!, context: inner } }
      const { call, did } = standInBrowser(services, 'outreach', own, { spoils })
      const press = async () => {
        for (const name of clicks)
          await call('browser_click', { ref: 2 }, { names: [name], menu: name === 'More' })
        throw new Error('stops')
      }
      await send(
        request.prompt,
        (step) => (early ? press() : call(step.name, step.input)),
        [],
        async (at) => {
          if (at !== 'claimed') return
          const { exact, stop } = await call('browser_set', { ref: 1, value: a.text })
          assert.deepEqual([exact, !!stop], [!spoils, !!spoils])
          await press()
        },
      ).catch(() => {})
      assert.deepEqual(
        did.slice(early ? 0 : 1),
        spoils ? [] : clicks.map((name) => 'click ' + name),
      )
      reached = true
      return killed
        ? never()
        : JSON.stringify({ blocked: 'review', why: ' The page\nshowed a limit. ' })
    })
    const { backgroundBrowser } = host.services()
    await backgroundBrowser.choose(use as 'background')
    await backgroundBrowser.record('signed_in')
    await host.outreach(approval('42', a))
    await host.windowPassed()
    if (killed) {
      await until('the wall', () => reached)
      await host.crash()
      await sql`update workflow_runs set status='failed'`.execute(host.db)
      await host.start()
      await host.check()
    }
    await until('the end', async () => (await host.state('alex-' + i)) === end)
    const { leads: now, error } = await host.outreach({ jobId: '42', action: 'read' })
    const { revision, text, stopped } = now.find(({ id }: { id: string }) => id === a.id)
    assert.equal(text, a.text)
    // The page says why, beside this person and not as a failed search.
    const told = killed || use === 'person' ? undefined : 'The page showed a limit.'
    assert.deepEqual([stopped, error], [told, undefined])
    // Only what identifies the person and the message is in the task.
    const sent = host.asked.at(-1)!.prompt
    assert.doesNotMatch(sent.slice(sent.lastIndexOf('Targets ')), /company|role|Synthetic/)
    if (end === 'blocked') {
      const { leads } = await host.outreach({ ...approval('42', a), revision })
      const again = leads.find(({ id }: { id: string }) => id === a.id)
      assert.deepEqual([again.state, again.stopped], ['queued', undefined])
      await host.outreach({ jobId: '42', action: 'cancel', id: a.id, revision: again.revision })
    }
    await until('the last run', host.settled)
  }
})

void test('a send moves to the person’s browser only while nothing was begun', async (t) => {
  const cases = [
    { begun: false, a: lead('alex') },
    { begun: true, a: lead('blake') },
  ]
  const host = await app(t, { '42': { account, leads: cases.map(({ a }) => a) } })
  await host.start()
  for (const { begun, a } of cases) {
    const [asked, runs] = [host.asked.length, (await host.runs()).length]
    const sends: string[] = []
    host.finishes(async (request) => {
      const own = request.browser!.use === 'background'
      // A crash before the answer would find this, as it does for the assistant itself.
      await host.queue.begin({ ...request, kind: request.capability, provider: 'stand-in' })
      if (own && !begun) return '{"blocked":"signIn"}'
      let ended = false
      await Promise.race([
        send(request.prompt, request.steps!.answer, sends, async (at) => {
          if (!own || at !== 'claimed') return
          ended = true
          await never()
        }),
        until('the wall', () => ended).catch(() => {}),
      ])
      return own ? '{"blocked":"signIn"}' : '{}'
    })
    const { backgroundBrowser } = host.services()
    await backgroundBrowser.choose('background')
    await backgroundBrowser.record('signed_in')
    await host.outreach(approval('42', a))
    await host.windowPassed()
    await until('the end', async () => (await host.runs()).length > runs && host.settled())
    assert.deepEqual(
      host.asked.slice(asked).map(({ browser }) => browser!.use),
      begun ? ['background'] : ['background', 'person'],
    )
    assert.equal(sends.length, begun ? 0 : 1)
    assert.equal(await host.state(begun ? 'blake' : 'alex'), begun ? 'blocked' : 'sent')
  }
  await host.crash()
})

void test('an assistant that gives up without a call is asked again, and never after a click', async (t) => {
  const note = 'Hi Alex,\n\nI’d like to connect.\n\nIt’s about the synthetic role. '
  // How many turns give up first, or a turn that stops after a click.
  const cases = [
    ['alex', 1, 2, 'sent'],
    ['blake', 9, 3, 'blocked'],
    ['casey', 'click', 1, 'uncertain'],
  ] as const
  const people = cases.map(([slug]) => ({ ...lead(slug), connection: 'none', text: note }))
  const host = await app(t, { '42': { account, leads: people } })
  await host.start()
  await host.services().backgroundBrowser.choose('background')
  for (const [i, [slug, given, turns, end]] of cases.entries()) {
    const a = people[i]
    const [asked, runs] = [host.asked.length, (await host.runs()).length]
    const services = { kysely: host.db, catalogSheets: localSheetStore(host.db) }
    const sends: string[] = []
    let works = false
    host.ends(async (request) => {
      if (given === 'click') {
        await host.queue.startedWork(request.taskId)
        return { answer: '{"blocked":"browser"}' }
      }
      if (!works && host.asked.length - asked <= given)
        return { error: { code: 'invalid_output', message: noCall, effects: 'none' } }
      const context = (request.steps!.context as { inner: never }).inner
      const { call } = standInBrowser(services, 'outreach', {
        ...request,
        steps: { ...request.steps!, context },
      })
      const step = (each: StepCall) => call(each.name, each.input)
      await send(request.prompt, step, sends, async (at) => {
        if (at === 'claimed') await call('browser_set', { ref: 1, value: note })
        if (at === 'verified') await call('browser_click', { ref: 2 }, { names: ['Send'] })
      })
      return { answer: '{}' }
    })
    await host.outreach(approval('42', a))
    await host.windowPassed()
    await until('the end', async () => (await host.runs()).length > runs && host.settled())
    assert.deepEqual([host.asked.length - asked, await host.state(slug)], [turns, end])
    assert.deepEqual(sends, end === 'sent' ? [a.id + ' ' + note] : [])
    const view = await host.outreach({ jobId: '42', action: 'read' })
    assert.equal(view.error, end === 'blocked' ? 'unsent' : undefined)
    if (end === 'blocked') {
      // The text is kept to the letter, and the person can approve it again without a search.
      const { revision, text } = view.leads[i]
      assert.equal(text, note)
      const after = await host.outreach({ ...approval('42', a), revision, text })
      assert.deepEqual([after.leads[i].state, after.error], ['queued', undefined])
      works = true
      await host.windowPassed()
      await until('the send', async () => (await host.state(slug)) === 'sent' && host.settled())
      assert.deepEqual(sends, [a.id + ' ' + note])
    }
  }
})
