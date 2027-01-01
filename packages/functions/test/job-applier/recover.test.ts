import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { requestAssessment, readReview } from '../../src/job-applier/assessment.js'
import { afterCheck, archiveClosed } from '../../src/job-applier/codex-actions.js'
import { clickBegins } from '../../src/job-applier/form-steps.js'
import { claim, enqueue, lookup, status, type Run } from '../../src/job-applier/codex-queue.js'
import { documentProposal } from '../../src/job-applier/document-proposals.js'
import { DocumentContext } from '../../src/job-applier/outline.schemas.js'
import { Extraction } from '../../src/job-applier/requirement.schemas.js'
import { acceptExtraction, postingSnapshot } from '../../src/job-applier/requirements.js'
import { runPath } from '../../src/job-applier/outline.js'
import { readJson, writeJson } from '../../src/job-applier/storage.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { readTracker, updateTracker } from '../../src/job-applier/tracker.js'
import type { TaskError, TaskRequest } from '../../src/providers/contract.js'
import { readRemarks } from '../../src/providers/remarks.js'
import { answerStep } from '../../src/providers/task-steps.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { setEnv } from '../lib/fixtures/set-env.js'
import { standInChrome } from '../lib/fixtures/stand-in-chrome.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { approvedFill, page } from './fixtures/approved-fill.js'
import { browserAssistant, field } from './fixtures/browser-assistant.js'
import { documentInput } from '../lib/fixtures/areas/documents.js'
import { fakeProvider } from '../providers/fake-provider.js'
import oldGraph from './fixtures/dispatch-before-0027.json' with { type: 'json' }

const captured = {
  company: 'Example',
  title: 'Head of Product',
  url: page,
  fields: [{ label: 'Years of experience', kind: 'number', required: true }],
}
const reviewed = {
  findings: [{ number: 1, status: 'covered', quotes: ['Led teams.'], reason: 'Direct evidence.' }],
}

async function app(t: TestContext) {
  const host = await localApp(t, { synthetic: true, assistant: 'process.exit(1)' })
  /** `limit`: the next turn meets a usage limit, with these effects. The one after does not. */
  type Plan = { answer?: unknown; hang?: boolean; fill?: string; limit?: 'none' | 'possible' }
  let plan: Plan = {}
  const entered: string[] = []
  let assistant!: ReturnType<typeof browserAssistant>
  // What one turn does. A turn that hangs dies with the app.
  const work = async (request: TaskRequest<unknown>) => {
    const { answer, fill, hang, limit } = plan
    plan = { ...plan, limit: undefined }
    if (limit) throw { code: 'quota', effects: limit }
    if (fill) {
      await field(request, 'approved_form_answers', { url: fill })
      entered.push('entered')
    }
    if (hang) return new Promise(() => {})
    if (fill) await field(request, 'report_form_field', { number: 1, state: 'filled' })
    return answer
  }
  const use = (later = false) => {
    assistant = browserAssistant(work, later)
    setProviderForTests(assistant.provider)
  }
  use()
  t.after(() => setProviderForTests(null))
  const { db, paths } = host
  await db.deleteFrom('jobApplierCatalogRows').execute()
  const store = localSheetStore(db, undefined, paths)
  const check = () => host.schedule('startSavedRequests')
  return {
    ...host,
    store,
    assistant: (next: Plan) => void (plan = next),
    /** Tasks wait for the test from now on, as they do for the desktop app. */
    later: () => use(true),
    browser: () => assistant,
    turns: () => assistant.requests,
    fields: () => entered,
    /** Kills the app. A turn it was running itself is lost with it. */
    async kill() {
      await host.kill()
      for (const { taskId } of assistant.requests)
        if (assistant.task(taskId)?.state.state === 'running') assistant.lose(taskId)
    },
    check,
    /** A review requested the way the app does it. */
    async askReview(document: 'eu' | 'us' = 'eu') {
      const { review } = await host.post('/editor/assessment/request', {
        jobId: '42',
        document,
        version: 'a'.repeat(64),
        text: 'Led teams.',
        criteria: [{ text: 'Lead', quote: 'Lead', group: 'core' }],
      })
      return { jobId: '42', document, requestId: review.revision as string }
    },
    /** Lets the one-minute schedule carry the request to its end, and nothing beyond it. */
    async ends(ticket: Pick<Run, 'jobId' | 'requestId'>) {
      await until('the outcome of ' + ticket.requestId, async () => {
        if (await this.running()) return false
        if (!['queued', 'running'].includes((await status(db, ticket)).state)) return true
        await due(ticket.requestId)
        await check()
        return false
      })
      return (await lookup(db, ticket))!
    },
    events: async (requestId: string) =>
      (
        await db
          .selectFrom('jobApplierEvents')
          .select('eventKey')
          .where('eventKey', 'like', 'codex:' + requestId + ':%')
          .execute()
      ).map((e) => e.eventKey.split(':').slice(2).join(':')),
    runs: async () =>
      (
        await db
          .selectFrom('workflowRuns')
          .select('status')
          .where('workflow', '=', 'dispatchCodex')
          .orderBy('createdAt')
          .execute()
      ).map((r) => r.status),
    running: async () =>
      (
        await db
          .selectFrom('workflowRuns')
          .select('workflowRunId')
          .where('workflow', '=', 'dispatchCodex')
          .where('status', '=', 'running')
          .execute()
      ).length,
    due,
    steps: async () =>
      (
        await db
          .selectFrom('workflowStep')
          .select(['stepName', 'status'])
          .orderBy('createdAt')
          .execute()
      ).map((s) => s.stepName + ' ' + s.status),
    async capture() {
      const { version } = (await readTracker(db, store, paths)).jobs.find((j) => j.id === '42')!
      const change = { jobId: '42', version, request: 'capture' as const }
      const { action } = await updateTracker(db, store, change, paths)
      await due(action!.requestId)
      return action!
    },
    async review() {
      const key = { jobId: '42', document: 'eu' as const }
      const criteria = [{ text: 'Lead', quote: 'Lead', group: 'core' as const }]
      const { review } = await requestAssessment({ ...key, text: 'Led teams.', criteria }, paths)
      const run = { ...key, kind: 'review' as const, requestId: review.revision }
      await enqueue(db, run)
      await due(run.requestId)
      return run
    },
    async fill() {
      const action = await approvedFill(db, store, paths)
      await due(action.requestId)
      return action
    },
    job: async () => (await readTracker(db, store, paths)).jobs.find((j) => j.id === '42')!,
  }
  /** Old enough for the schedule, which leaves the last 15 seconds to the request itself. */
  async function due(requestId: string) {
    await db
      .updateTable('jobApplierCodexRuns')
      .set({ updatedAt: Date.now() - 60_000 })
      .where('requestId', '=', requestId)
      .execute()
  }
}

// The answer is stored before the step ends, so a second attempt finds it and asks nobody. The fill
// below dies before `saveAssistantTurn`, and a claim that is repeated is tried without the app.
for (const { at, moment, attempts = 1, answer = captured, state = 'done' } of [
  { at: 'startAssistantTurn', moment: 'after', attempts: 2 },
  { at: 'saveAssistantTurn', moment: 'after' },
  {
    at: 'settleAssistantTurn',
    moment: 'after',
    answer: { ...captured, title: 'Other' },
    state: 'blocked',
  },
  { at: 'publishCodexOutcome', moment: 'after' },
] as const)
  void test(`the app dies ${moment} ${at}`, async (t) => {
    const host = await app(t)
    host.assistant({ answer })
    const ticket = await host.capture()
    const died = host.dieAt(at, moment)
    await host.start()
    await host.check()
    await died
    await host.kill()
    await host.start()
    const row = await host.ends(ticket)
    assert.equal(row.state, state)
    assert.equal(host.turns().length, 1)
    assert.deepEqual(await host.events(ticket.requestId), [state + ':' + attempts])
    // A lost turn fails its run, and the request's next run goes on.
    const lost = attempts > 1 ? ['failed'] : []
    assert.deepEqual(await host.runs(), [...lost, state === 'done' ? 'completed' : 'failed'])
    assert.equal((await host.job()).pages, state === 'done' ? 1 : 0)
  })

void test('a filled page whose record was lost is recorded without a second fill', async (t) => {
  const host = await app(t)
  host.assistant({ fill: page, answer: { review: true, valid: true, nextAction: 'submit' } })
  const ticket = await host.fill()
  const died = host.dieAt('saveAssistantTurn', 'before')
  await host.start()
  await host.check()
  await died
  await host.kill()
  await host.start()
  assert.equal((await host.ends(ticket)).state, 'done')
  assert.equal(host.turns().length, 1)
  assert.deepEqual(await host.events(ticket.requestId), ['done:1'])
  assert.deepEqual(await host.runs(), ['completed'])
  assert.match((await host.job()).lastAction, /Ready to submit/)
})

void test('a killed form fill is blocked, never asked again, and shown as failed', async (t) => {
  const host = await app(t)
  host.assistant({ fill: page, hang: true })
  const ticket = await host.fill()
  await host.start()
  await host.check()
  await until('the field', () => host.fields().length)
  await host.kill()
  await host.start()
  const row = await host.ends(ticket)
  assert.equal(row.state, 'blocked')
  assert.equal(row.reason, 'interrupted')
  assert.equal(host.turns().length, 1)
  assert.deepEqual(await host.runs(), ['failed', 'failed'])
  assert.ok((await host.steps()).includes('Ask the assistant failed'))
  assert.deepEqual(await host.events(ticket.requestId), ['blocked:1'])
})

void test('a review at its usage limit waits, is asked again and finishes by itself', async (t) => {
  const host = await app(t)
  host.assistant({ limit: 'none', answer: reviewed })
  const ticket = await host.review()
  await host.start()
  const row = await host.ends(ticket)
  assert.equal(row.state, 'done')
  assert.equal(host.turns().length, 2)
  assert.equal(host.turns()[0].taskId, host.turns()[1].taskId)
  assert.deepEqual(await host.runs(), ['completed'])
  assert.ok((await host.steps()).includes('Wait out the usage limit 1 succeeded'))
})

// Whether or not the limit came before anything was typed, a form is entered once.
for (const [limit, reason] of [
  ['possible', 'interrupted'],
  ['none', 'quota'],
] as const)
  void test(`a fill stopped by a usage limit, effects ${limit}, is never asked again`, async (t) => {
    const host = await app(t)
    host.assistant({ limit })
    const ticket = await host.fill()
    await host.start()
    const row = await host.ends(ticket)
    assert.deepEqual([row.state, row.reason], ['blocked', reason])
    assert.equal(host.turns().length, 1)
    assert.ok(!(await host.steps()).some((step) => step.startsWith('Wait out')))
  })

void test('a killed review is asked once more, and after a second kill it is blocked', async (t) => {
  const host = await app(t)
  for (const kills of [1, 2]) {
    host.assistant({ hang: true })
    const before = host.turns().length
    const ticket = await host.review()
    for (let count = 1; count <= kills; count++) {
      await host.start()
      if (count > 1) await until('the lost run', async () => !(await host.running()))
      await host.due(ticket.requestId)
      await host.check()
      await until('turn ' + count, () => host.turns().length === before + count)
      await host.kill()
    }
    host.assistant({ answer: reviewed })
    await host.start()
    const row = await host.ends(ticket)
    assert.equal(host.turns().length, before + 2)
    if (kills === 1) {
      assert.equal(row.state, 'done')
      assert.equal(readReview(ticket, host.paths).review?.pending, false)
      assert.deepEqual(await host.runs(), ['failed', 'completed'])
    } else assert.deepEqual([row.state, row.reason], ['blocked', 'interrupted'])
  }
})

void test('a second browser request for a job waits, and a cancel frees the job', async (t) => {
  // A running turn looks for its cancellation every 1.5 seconds.
  const repeat = globalThis.setInterval
  const often = (run: () => void, ms?: number) => repeat(run, ms === 1500 ? 20 : ms)
  t.mock.method(globalThis, 'setInterval', often as typeof setInterval)
  const host = await app(t)
  host.assistant({ hang: true })
  const first = await host.capture()
  await host.start()
  await host.check()
  await until('the turn', () => host.turns().length)
  host.assistant({
    answer: { lead: 'Synthetic', profile: 'https://www.linkedin.com/in/synthetic/', message: 'Hi' },
  })
  const before = await host.job()
  await host.post('/editor/tracker/change', {
    jobId: '42',
    version: before.version,
    request: 'lead',
  })
  const { token } = (await host.job()).requests.find((r) => r.kind === 'lead')!
  const second = { jobId: '42', requestId: token }
  await until('the wait', async () =>
    (await host.steps()).some((step) => step.startsWith('Wait for this job #3')),
  )
  assert.equal((await status(host.db, second)).state, 'queued')
  assert.equal(host.turns().length, 1)
  const { version } = await host.job()
  await host.post('/editor/tracker/change', {
    jobId: '42',
    version,
    finish: { token: first.requestId, result: 'Cancelled' },
  })
  assert.equal((await status(host.db, first)).state, 'cancelled')
  assert.equal((await host.ends(second)).state, 'done')
  assert.equal((await lookup(host.db, first))!.state, 'cancelled')
  assert.equal(host.turns().length, 2)
})

void test('reviews of two documents run beside a job’s browser work, and one document’s in turn', async (t) => {
  const host = await app(t)
  // Nothing here ever ends, so each turn that begins does so beside the others.
  host.assistant({ hang: true })
  await host.capture()
  await host.start()
  await host.check()
  await until('the browser turn', () => host.turns().length === 1)
  const eu = await host.askReview()
  await host.askReview('us')
  await until('three turns at once', () => host.turns().length === 3)
  assert.equal(await host.running(), 3)
  const next = { ...eu, kind: 'review' as const, requestId: 'next' }
  await enqueue(host.db, next)
  const noRun = { getRun: () => Promise.resolve(null) }
  assert.deepEqual(await claim(host.db, noRun, next, 'another-run'), { turn: 'wait' })
})

void test('requests made in the app start at once', async (t) => {
  const host = await app(t)
  host.assistant({ answer: captured })
  await host.start()
  const ended = (count: number) =>
    until(count + ' ended runs', async () => {
      const all = await host.runs()
      return all.length === count && !all.includes('running')
    })
  const { version } = await host.job()
  await host.post('/editor/tracker/change', { jobId: '42', version, request: 'capture' })
  await ended(1)
  host.assistant({ answer: reviewed })
  await host.askReview()
  await ended(2)
  assert.deepEqual(await host.runs(), ['completed', 'completed'])
})

void test('a request saved before the app died is started once by the schedule', async (t) => {
  const host = await app(t)
  host.assistant({ answer: captured })
  const ticket = await host.capture()
  assert.deepEqual(await host.runs(), [])
  await host.start()
  await Promise.all([host.check(), host.check()])
  assert.equal((await host.ends(ticket)).state, 'done')
  assert.equal(host.turns().length, 1)
  assert.equal((await host.runs()).length, 1)
})

void test('rows from the earlier version finish or are settled', async (t) => {
  const host = await app(t)
  host.assistant({ answer: { blocked: 'tab' } })
  const old = (jobId: string, kind: Run['kind'], state: string, attempts: number) => {
    const row = { jobId, kind, state, attempts, requestId: crypto.randomUUID() }
    return { ...row, updatedAt: 1, reason: state === 'blocked' ? 'tab' : null }
  }
  const rows = {
    fill: old('42', 'fill', 'running', 1),
    readTwice: old('43', 'capture', 'running', 2),
    queued: old('42', 'review', 'queued', 0),
    blocked: old('42', 'capture', 'blocked', 1),
    done: old('42', 'capture', 'done', 1),
    cancelled: old('42', 'capture', 'cancelled', 0),
  }
  await host.db.insertInto('jobApplierCodexRuns').values(Object.values(rows)).execute()
  for (const { jobId, kind, requestId } of [rows.fill, rows.readTwice])
    await sql`update job_applier_applications set data_json=json_set(data_json,'$.requests',json(${JSON.stringify(
      [{ kind, token: requestId, answerIds: [], createdAt: '2026-01-01T00:00:00Z' }],
    )})) where job_id=${jobId}`.execute(host.db)
  await host.start()
  for (const row of Object.values(rows)) await host.ends(row)
  const after = async (row: { jobId: string; requestId: string }) => {
    const { state, reason } = (await lookup(host.db, row))!
    return [state, reason]
  }
  assert.deepEqual(await after(rows.fill), ['blocked', 'interrupted'])
  assert.deepEqual(await after(rows.readTwice), ['blocked', 'interrupted'])
  // Its review file is gone, so nothing is asked.
  assert.equal((await after(rows.queued))[0], 'blocked')
  assert.deepEqual(await after(rows.blocked), ['blocked', 'tab'])
  assert.deepEqual(await after(rows.done), ['done', null])
  assert.deepEqual(await after(rows.cancelled), ['cancelled', null])
  assert.deepEqual(host.turns(), [])
})

for (const { step, state, kind, expected, turns } of [
  { step: 'running', state: 'running', kind: 'capture', expected: 'done', turns: 1 },
  { step: 'running', state: 'running', kind: 'fill', expected: 'blocked', turns: 0 },
  { step: 'succeeded', state: 'done', kind: 'capture', expected: 'done', turns: 0 },
] as const)
  void test(`an unfinished old run, ${kind} ${state}, step ${step}`, async (t) => {
    const host = await app(t)
    host.assistant({ answer: captured })
    const ticket = await (kind === 'fill' ? host.fill() : host.capture())
    await host.db
      .updateTable('jobApplierCodexRuns')
      .set({ state, attempts: 1 })
      .where('requestId', '=', ticket.requestId)
      .execute()
    const { graphHash } = oldGraph
    const input = JSON.stringify(ticket)
    await sql`insert into workflow_versions(workflow_name,graph_hash,graph,source)
      values('dispatchCodex',${graphHash},${JSON.stringify(oldGraph)},'dsl')`.execute(host.db)
    await sql`insert into workflow_runs(workflow_run_id,workflow,status,input,graph_hash,inline,wire,created_at,updated_at)
      values('old-run','dispatchCodex','running',${input},${graphHash},0,'{}','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`.execute(
      host.db,
    )
    const name = 'Run and verify the requested Codex turn'
    await sql`insert into workflow_step(workflow_step_id,workflow_run_id,step_name,rpc_name,data,status,result,retries,current_attempt,lease_expires_at,created_at,updated_at)
        values('old-step','old-run',${name},'runCodexTurn',${input},${step},${step === 'succeeded' ? '{"state":"done"}' : null},0,1,1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`.execute(
      host.db,
    )
    await sql`insert into workflow_step_history(history_id,workflow_step_id,status,attempt,created_at)
        values('old-history','old-step',${step},1,'2026-01-01T00:00:00.000Z')`.execute(host.db)
    await host.start()
    const row = await host.ends(ticket)
    assert.equal(row.state, expected, host.output())
    assert.equal(host.turns().length, turns)
    assert.equal((await host.events(ticket.requestId)).length, 1)
  })

void test('a request is never taken from a run that is still going', async (t) => {
  const { db, capture } = await app(t)
  const ticket = await capture()
  const under = (status?: string) => ({
    getRun: () => Promise.resolve(status ? { status } : null),
  })
  assert.deepEqual(await claim(db, under(), ticket, 'one'), { turn: 'mine', attempt: 1 })
  for (const state of ['running', 'suspended', 'compensating'])
    assert.deepEqual(await claim(db, under(state), ticket, 'two'), { turn: 'wait' })
  assert.equal((await lookup(db, ticket))!.runId, 'one')
  // The run's own claim step may be repeated.
  assert.deepEqual(await claim(db, under('running'), ticket, 'one'), { turn: 'mine', attempt: 1 })
  assert.deepEqual(await claim(db, under('failed'), ticket, 'two'), { turn: 'mine', attempt: 2 })
  // The run is gone, and a request is read at most twice.
  assert.deepEqual(await claim(db, under(), ticket, 'three'), { turn: 'over' })
  assert.equal((await lookup(db, ticket))!.state, 'blocked')
})

/** Starts a fill that waits for a desktop worker, and returns its task and field calls. */
async function waitingFill(t: TestContext) {
  const host = await app(t)
  host.later()
  const ticket = await host.fill()
  await host.start()
  await host.check()
  await until('the task', () => host.turns().length)
  const [asked] = host.turns()
  assert.equal(asked.capability, 'browser.act')
  const saved = async () => (await lookup(host.db, ticket))!
  // A stored task keeps only its handler and context, and each call finds the app as it is now.
  const { handler } = asked.steps!
  const context = JSON.parse(JSON.stringify(asked.steps!.context))
  const call = (name: string, input: unknown) =>
    answerStep(host.services() as never, { handler, context }, { name, input }) as ReturnType<
      typeof field
    >
  return {
    ...host,
    ticket,
    saved,
    call,
    begin: () => call('approved_form_answers', { url: page }),
    report: (state: string) => call('report_form_field', { number: 1, state }),
    restart: async () => {
      await host.kill()
      await host.start()
    },
    context,
  }
}
const refused = { stop: true, blocked: 'review' }

void test('a fill goes on after a restart between two field calls, and is never begun again', async (t) => {
  const host = await waitingFill(t)
  assert.deepEqual(Object.keys(host.context).sort(), ['attempt', 'jobId', 'requestId'])
  // Out of turn: nothing was assigned yet.
  assert.deepEqual(await host.report('filled'), refused)
  assert.equal((await host.begin()).action!.answer, '7')
  await host.restart()
  // The reply may have been lost, so the same field is given again and progress stays.
  assert.deepEqual([(await host.begin()).number, (await host.begin()).attempt], [1, 1])
  assert.deepEqual(await host.report('filled'), { done: true })
  await host.restart()
  // Repeated calls after the last field hand out nothing.
  assert.deepEqual(await host.report('filled'), { done: true })
  assert.deepEqual(await host.begin(), { done: true })
  assert.deepEqual(await host.report('error'), refused)
  const answer = { review: true, valid: true, nextAction: 'submit' }
  await host.browser().collect(host.ticket.requestId, async () => answer)
  assert.equal((await host.ends(host.ticket)).state, 'done')
  assert.equal(host.turns().length, 1)
  assert.match((await host.job()).lastAction, /Ready to submit/)
  assert.deepEqual(await host.begin(), refused)
})

void test('two reports at once count one field once', async (t) => {
  const host = await waitingFill(t)
  await host.begin()
  const replies = await Promise.all([host.report('error'), host.report('filled')])
  assert.ok(replies.every((reply) => reply.done || reply.stop || reply.attempt === 2))
  const { fields } = JSON.parse((await host.saved()).progressJson!)
  assert.equal(fields.length, 1)
  assert.equal(fields[0].state, 'filled')
})

void test('a worker lost during a fill leaves it blocked until the person says it went in', async (t) => {
  const host = await waitingFill(t)
  await host.begin()
  host.browser().lose(host.ticket.requestId)
  const row = await host.ends(host.ticket)
  assert.deepEqual([row.state, row.reason], ['blocked', 'interrupted'])
  await host.check()
  assert.equal(host.turns().length, 1)
  assert.deepEqual(await host.begin(), refused)
  const { version } = await host.job()
  await host.post('/editor/tracker/change', {
    jobId: '42',
    version,
    finish: { token: host.ticket.requestId, result: 'Filled in', checked: true },
  })
  const checked = await host.ends(host.ticket)
  assert.deepEqual([checked.state, checked.reason], ['done', 'checked'])
  assert.deepEqual((await host.job()).requests, [])
  assert.equal(host.turns().length, 1)
})

void test('a fill cancelled half-way gives out no more fields and is withdrawn', async (t) => {
  const host = await waitingFill(t)
  await host.begin()
  const { version } = await host.job()
  await host.post('/editor/tracker/change', {
    jobId: '42',
    version,
    finish: { token: host.ticket.requestId, result: 'Cancelled' },
  })
  assert.deepEqual(await host.report('filled'), refused)
  assert.equal((await host.ends(host.ticket)).state, 'cancelled')
  assert.equal(host.browser().task(host.ticket.requestId)?.state.state, 'failed')
  assert.equal(host.turns().length, 1)
})

void test('a form that fails in the background browser goes once to the person’s, and ends there', async (t) => {
  const host = await waitingFill(t)
  const { requestId } = host.ticket
  const say = async (nth: number, answer: object) => {
    await until('turn ' + nth, () => host.turns().length === nth)
    await host.browser().collect(requestId, async () => answer)
  }
  const inBackground = () =>
    host.db.updateTable('jobApplierCodexRuns').set({ browser: 'background' }).execute()
  const why = async () => (await status(host.db, host.ticket)).movedFor
  await inBackground()
  assert.deepEqual(await host.call('approved_form_answers', { url: page + '/other' }), {
    stop: true,
    blocked: 'tab',
  })
  // What one browser shows is no proof that the job is closed.
  await say(1, { blocked: 'closed', why: 'No longer accepting applications' })
  await until('the move', () => host.turns().length === 2)
  const moved = await status(host.db, host.ticket)
  assert.deepEqual([moved.state, moved.movedFor, moved.quote], ['running', 'closed', undefined])
  assert.equal((await host.saved()).browser, 'person')
  // A sign-in there is the person's, and the same form goes on after it.
  await say(2, { blocked: 'signIn' })
  await until('the sign-in', async () => (await host.saved()).waitsFor === 'humanCheck')
  assert.equal(await why(), 'closed')
  await host.post('/forms/go-on', host.ticket)
  // Words that do not say it leave the job alone.
  await say(3, { blocked: 'closed', why: ' This page\nis not here ' })
  const row = await host.ends(host.ticket)
  assert.deepEqual([row.state, row.reason], ['blocked', 'closed'])
  const { quote, movedFor } = await status(host.db, host.ticket)
  assert.deepEqual([quote, movedFor], ['This page is not here', undefined])
  const { items } = await host.post('/editor/actions', {})
  assert.ok((items as { kind: string }[]).some(({ kind }) => kind === 'formClosed'))
  assert.equal((await host.job()).archived, undefined)
  assert.equal(host.turns().length, 3)
})

void test('a job that both browsers show as closed is archived once, also when the step runs again', async (t) => {
  const host = await waitingFill(t)
  const { jobId, requestId } = host.ticket
  const closed = { blocked: 'closed', why: ' No longer\naccepting applications ' }
  await host.db.updateTable('jobApplierCodexRuns').set({ browser: 'background' }).execute()
  await host.browser().collect(requestId, async () => closed)
  await until('the move', () => host.turns().length === 2)
  await host.browser().collect(requestId, async () => closed)
  const row = await host.ends(host.ticket)
  assert.deepEqual([row.state, row.reason], ['cancelled', 'closed'])
  assert.ok((await host.steps()).includes('Archive a closed job succeeded'))
  const { version, archived } = await host.job()
  assert.deepEqual([archived?.reason, archived?.by], ['unavailable', 'app'])
  const turn = { jobId, requestId, attempt: 1, provider: 'fake' }
  assert.equal(await archiveClosed(host.services() as never, turn), true)
  assert.equal((await host.job()).version, version)
  const events = await host.db
    .selectFrom('jobApplierEvents')
    .select('summary')
    .where('jobId', '=', jobId)
    .execute()
  assert.deepEqual(
    events.map(({ summary }) => summary.split('. ')[1]),
    ['Its application page says “No longer accepting applications”.'],
  )
  assert.ok(!(await host.runs()).includes('failed'))
  assert.deepEqual(
    (await host.post('/editor/actions', {})).items.filter(
      (i: { jobId: string }) => i.jobId === jobId,
    ),
    [],
  )
})

void test('which stops in the background browser move a form, and which end it', async (t) => {
  const host = await waitingFill(t)
  const { jobId, requestId } = host.ticket
  const turn = { jobId, requestId, attempt: 1, provider: 'fake' }
  const services = host.services() as never
  const task = host.browser().task(requestId)!
  const table = 'jobApplierCodexRuns'
  // The run waits for its answer meanwhile, so each case is decided on its own.
  const decide = async (answer: object | TaskError['code'], row = {}) => {
    const fresh = { reason: null, movedFor: null, mayBeSent: 0, progressJson: null }
    const set = { browser: 'background' as const, ...fresh, ...row }
    await host.db.updateTable(table).set(set).execute()
    if (typeof answer === 'string')
      task.state = { state: 'failed', error: { code: answer, message: '', effects: 'possible' } }
    else Object.assign(task, { state: { state: 'ready' }, answer: JSON.stringify(answer) })
    const { next } = await afterCheck(services, turn, host.paths)
    const after = await host.saved()
    task.state = { state: 'running' }
    return next === 'again' ? (after.movedFor ?? after.reason) : next
  }
  const stops = ['signIn', 'tab', 'closed', 'browser', 'fileAccess', 'review', 'humanCheck']
  for (const blocked of stops) assert.equal(await decide({ blocked }), blocked)
  // A case no reason fits moves too, unless the worker judges that no browser helps.
  const uncovered = { blocked: 'other', why: 'The form asks for a made-up code word.' }
  assert.equal(await decide(uncovered), 'review')
  assert.equal(await decide({ ...uncovered, next: 'otherBrowser' }), 'review')
  assert.equal(await decide({ ...uncovered, next: 'signIn' }), 'signIn')
  assert.equal(await decide({ ...uncovered, next: 'closed' }), 'closed')
  for (const next of ['later', 'askPerson'])
    assert.equal(await decide({ ...uncovered, next }), 'none')
  // Advice changes nothing about a stop that has a path of its own.
  assert.equal(await decide({ blocked: 'humanCheck', next: 'later' }), 'humanCheck')
  const sentMaybe = { blocked: 'mayBeSent', next: 'otherBrowser' }
  assert.equal(await decide(sentMaybe), 'none')
  assert.equal(await decide({ ...uncovered, next: 'otherBrowser' }, { mayBeSent: 1 }), 'none')
  const kept = (await readRemarks(host.db)).map(({ taskId, kind, text }) => [taskId, kind, text])
  assert.deepEqual(kept, [[requestId, 'stopped', uncovered.why]])
  for (const code of ['timeout', 'unknown_outcome', 'invalid_output'] as const)
    assert.equal(await decide(code), 'failed')
  const progressJson = JSON.stringify({ activityAt: 1, fields: [] })
  const partial = { review: true, valid: false, nextAction: 'submit' }
  assert.equal(await decide(partial, { progressJson }), 'incomplete')
  // A click counts as sent until the page that follows is still the form, also if the app dies in it.
  const sent = async () => (await host.saved()).mayBeSent
  const { attempt } = turn
  const settle = await clickBegins(host.db, { jobId, requestId, attempt })
  assert.equal(await sent(), 1)
  await settle(true)
  assert.equal(await sent(), 0)
  await (
    await clickBegins(host.db, { jobId, requestId, attempt })
  )(false)
  await (
    await clickBegins(host.db, { jobId, requestId, attempt })
  )(true)
  assert.equal(await sent(), 1)
  // Possibly sent, cancelled, moved before, or a limit of the assistant that no browser changes.
  assert.equal(await decide({ blocked: 'mayBeSent' }), 'none')
  assert.equal(await decide({ blocked: 'tab' }, { mayBeSent: 1 }), 'none')
  assert.equal(await decide('unknown_outcome', { mayBeSent: 1 }), 'none')
  assert.equal(await decide({ blocked: 'tab' }, { reason: 'cancelled' }), 'none')
  assert.equal(await decide({ blocked: 'tab' }, { browser: 'person', reason: 'tab' }), 'none')
  assert.equal(await decide('quota'), 'none')
  // Closed there too, but the person may have sent a form that was filled in before.
  const earlier = { jobId, requestId: randomUUID() }
  await enqueue(host.db, { ...earlier, kind: 'fill' })
  const other = host.db.updateTable(table).where('requestId', '=', earlier.requestId)
  await other.set({ state: 'done' }).execute()
  const closed = { blocked: 'closed', why: 'This job is closed' }
  const set = { browser: 'person', reason: 'closed', mayBeSent: 0 } as const
  await host.db.updateTable(table).where('requestId', '=', requestId).set(set).execute()
  Object.assign(task, { state: { state: 'ready' }, answer: JSON.stringify(closed) })
  assert.equal(await archiveClosed(services, turn), false)
  assert.equal((await host.job()).archived, undefined)
  await host.db.deleteFrom(table).where('requestId', '=', earlier.requestId).execute()
  // What the app itself refuses, it refuses in every browser.
  await host.db.deleteFrom('jobApplierCatalogRows').execute()
  await assert.rejects(decide({ blocked: 'review' }), /recordsChanged/)
})

/**
 * An invented form with an invented human check, in the app's own browser. `check` says whether the
 * check clears while the worker waits, stays, or shows only on the page after a click.
 */
async function checkedForm(t: TestContext, check: 'clears' | 'stays' | 'after a click') {
  const { pathname } = new URL(page)
  const open = 'Invented human check open'
  const box = { name: 'Years of experience', role: 'textbox' }
  setEnv(t, {
    JOB_APPLIER_BROWSER_BIN: standInChrome({
      [pathname]: {
        ...(check === 'clears' ? { rebuilds: true } : {}),
        text: check === 'stays' ? open : '',
        controls: [
          { ...box, ...(check === 'clears' ? { notes: ' check', later: ' passed' } : {}) },
          { name: 'Look closer', to: '/invented-check' },
        ],
      },
      '/invented-check': { text: open },
    }),
  })
  const host = await app(t)
  host.later()
  const inUse = { id: 1, inUse: 1 }
  await host.db.insertInto('jobApplierBackgroundBrowser').values(inUse).execute()
  const ticket = await host.fill()
  await host.start()
  await host.check()
  const row = async () => (await lookup(host.db, ticket))!
  const answer = { review: true, valid: true, nextAction: 'submit' }
  type Page = { text?: string; stop?: boolean; refused?: string }
  return {
    ...host,
    ticket,
    row,
    items: async () =>
      ((await host.post('/editor/actions', {})).items as { kind: string }[]).map(
        ({ kind }) => kind,
      ),
    goOn: () => host.post('/forms/go-on', ticket),
    /** The turn that is asked now, done as the instructions say. */
    async turn(nth: number, there?: object) {
      await until('turn ' + nth, () => host.turns().length >= nth)
      const { steps } = host.turns()[nth - 1]
      const call = (name: string, input: unknown) =>
        answerStep(host.services() as never, steps!, { name, input }) as Promise<Page>
      const enter = async () => {
        await call('approved_form_answers', { url: page })
        await call('report_form_field', { number: 1, state: 'filled' })
        return answer
      }
      await host.browser().collect(ticket.requestId, async () => {
        // The person's browser is not driven here: `there` is what its worker found.
        if (steps!.handler !== 'browser') return there ?? enter()
        let seen = await call('browser_open', { url: page })
        if (check === 'after a click') {
          await enter()
          seen = await call('browser_click', { ref: 2 })
        } else seen = await call('browser_read', { wait: 1 })
        return seen.text!.includes(open) ? { blocked: 'humanCheck' } : enter()
      })
      return steps!.handler
    },
  }
}

void test('a human check that clears by itself is no reason to leave the background browser', async (t) => {
  const host = await checkedForm(t, 'clears')
  assert.equal(await host.turn(1), 'browser')
  const { state, browser, movedFor } = await host.ends(host.ticket)
  assert.deepEqual([state, browser, movedFor], ['done', 'background', null])
  assert.equal(host.turns().length, 1)
})

void test('a human check that stays moves the form to the person’s browser, where only they do it', async (t) => {
  const host = await checkedForm(t, 'stays')
  assert.equal(await host.turn(1), 'browser')
  // Asked again from the start, with the same approved answers, and without a question.
  await until('the move', () => host.turns().length === 2)
  const moved = await host.row()
  assert.deepEqual([moved.browser, moved.movedFor], ['person', 'humanCheck'])
  assert.equal(host.turns()[0].prompt, host.turns()[1].prompt)
  await host.turn(2, { blocked: 'browser' })
  await until('the wait', async () => (await host.row()).waitsFor === 'browser')
  assert.ok((await host.items()).includes('openBrowser'))
  await host.goOn()
  await host.turn(3, { blocked: 'humanCheck' })
  await until('the check', async () => (await host.row()).waitsFor === 'humanCheck')
  // A restart changes nothing, and nothing is asked before the person says that it is done.
  await host.kill()
  await host.start()
  await host.check()
  assert.ok((await host.items()).includes('checkInBrowser'))
  assert.equal((await status(host.db, host.ticket)).waitsFor, 'humanCheck')
  assert.equal(host.turns().length, 3)
  await host.goOn()
  assert.equal(await host.turn(4), 'form')
  const row = await host.ends(host.ticket)
  assert.deepEqual([row.state, row.browser, row.waitsFor], ['done', 'person', null])
  assert.equal((await host.job()).applied, '')
  assert.equal(host.turns().length, 4)
})

void test('a human check after a click that may have sent the form is uncertain, with no second try', async (t) => {
  const host = await checkedForm(t, 'after a click')
  await host.turn(1)
  const row = await host.ends(host.ticket)
  assert.deepEqual([row.state, row.reason, row.movedFor], ['blocked', 'interrupted', null])
  assert.ok((await host.items()).includes('fillInterrupted'))
  await host.check()
  assert.equal(host.turns().length, 1)
})

void test('a capture waits for a desktop worker through a restart, and is saved once', async (t) => {
  const host = await app(t)
  host.later()
  const ticket = await host.capture()
  await host.start()
  await host.check()
  await until('the task', () => host.turns().length)
  assert.equal(host.turns()[0].capability, 'browser.read')
  await host.kill()
  await host.start()
  await host.browser().collect(ticket.requestId, async () => captured)
  assert.equal((await host.ends(ticket)).state, 'done')
  assert.equal(host.turns().length, 1)
  assert.equal((await host.job()).pages, 1)
})

void test('a document that restarts cut off for good is written by a new run, and the page follows it', async (t) => {
  const host = await localApp(t, { synthetic: true })
  let asked = 0
  // No question is ever answered: each one is cut off by the next restart.
  setProviderForTests({
    ...fakeProvider([]),
    start: () => {
      asked++
      return new Promise<void>(() => {})
    },
  })
  t.after(() => setProviderForTests(null))
  const key = { id: '42', region: 'EU', document: 'resume' } as const
  const turn = (before: number) => until('the question', () => asked > before)
  await host.start()
  // Its requirements were read before.
  const wanted = { text: 'Sell B2B', quote: 'Synthetic', importance: 'required' }
  await acceptExtraction(localSheetStore(host.db), {
    ...{ jobId: '42', sourceHash: postingSnapshot('42').sourceHash },
    extraction: Extraction.parse({
      requirements: [{ ...wanted, priority: 'P1', kind: 'qualification' }],
    }),
  })
  const input = DocumentContext.parse({ ...documentInput, requirements: [] })
  const { runId: first } = await host.rpc().startWorkflow('generateReviewedDocument', input)
  const file = runPath(key)
  writeJson(file, first)
  await turn(0)
  const shown = () => host.rpc().invoke('getDocumentGeneration', { ...key, runId: first })
  /** Kills the app in the last attempt that the step has. */
  const loseForGood = async () => {
    await host.db
      .updateTable('workflowStep')
      .set({ currentAttempt: 11 })
      .where('status', '=', 'running')
      .where('rpcName', '=', 'startDocumentDraft')
      .execute()
    await host.kill()
    await host.start()
    const runId = readJson<string>(file, '')
    await until('the lost run', async () => (await host.runs.getRun(runId))?.status === 'failed')
    return runId
  }
  const seen = [first]
  for (let round = 0; round < 3; round++) {
    const before = asked
    const lost = await loseForGood()
    assert.equal(lost, seen.at(-1))
    assert.equal((await shown()).status, 'running', 'no failure in between')
    assert.equal((await documentProposal(host.services(), key))?.state, 'generating')
    await host.schedule('goOnWithLostRuns')
    await turn(before)
    // A second look starts nothing more.
    await host.schedule('goOnWithLostRuns')
    const { runId, status } = await shown()
    assert.deepEqual([runId, status], [readJson(file, ''), 'running'])
    assert.ok(!seen.includes(runId))
    seen.push(runId)
  }
  // Work that is lost again and again has failed, and the page says so.
  await loseForGood()
  const before = asked
  await host.schedule('goOnWithLostRuns')
  assert.equal(asked, before)
  assert.equal((await shown()).status, 'failed')
  assert.equal((await documentProposal(host.services(), key))?.state, 'failed')

  // A prepared application has done nothing outside either, so it is prepared and shown once more.
  const review = { jobId: '42', source: 'manual', region: 'EU' } as const
  const { runId } = await host.rpc().startWorkflow('reviewApplication', review)
  const rest = async (id: string) =>
    until('the review', async () => (await host.runs.getRun(id))?.status !== 'running')
  await rest(runId)
  const error = { message: "Workflow step 'x' lost its worker on every one of its 3 attempts" }
  await host.services().workflowService!.updateRunStatus(runId, 'failed', undefined, error)
  const reviews = async () =>
    (await host.db.selectFrom('workflowRuns').selectAll().execute()).filter(
      (run) => run.workflow === 'reviewApplication' && run.input === JSON.stringify(review),
    )
  await host.schedule('goOnWithLostRuns')
  await host.schedule('goOnWithLostRuns')
  const both = await reviews()
  assert.equal(both.length, 2)
  const next = both.find((run) => run.workflowRunId !== runId)!.workflowRunId
  await rest(next)
  // This job has no résumé here. That is a failure of its own, so it stays and is shown.
  assert.equal((await host.runs.getRun(next))?.status, 'failed')
  await host.schedule('goOnWithLostRuns')
  assert.equal((await reviews()).length, 2)
})
