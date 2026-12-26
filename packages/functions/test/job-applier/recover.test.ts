import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { requestAssessment, readReview } from '../../src/job-applier/assessment.js'
import { claim, enqueue, lookup, status, type Run } from '../../src/job-applier/codex-queue.js'
import {
  captureSubmissionForm,
  getSubmissionForm,
  reviseSubmissionAnswer,
} from '../../src/job-applier/forms.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { jobApplierPaths, writeJson } from '../../src/job-applier/storage.js'
import { readTracker, updateTracker } from '../../src/job-applier/tracker.js'
import { CaptureInput } from '../../src/functions/forms/forms.schemas.js'
import { syntheticDatabase, syntheticFiles } from '../lib/fixtures/synthetic.js'
import oldGraph from './fixtures/dispatch-before-0027.json' with { type: 'json' }

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const page = 'https://example.org/apply'
const captured = {
  company: 'Example',
  title: 'Head of Product',
  url: page,
  fields: [{ label: 'Years of experience', kind: 'number', required: true }],
}
const reviewed = {
  findings: [{ number: 1, status: 'covered', quotes: ['Led teams.'], reason: 'Direct evidence.' }],
}

const standIn = String.raw`#!/usr/bin/env node
// Speaks the app-server protocol, logs each turn it is asked for, and answers from assistant.json.
const fs = require('node:fs')
if (process.argv[2] === 'archive') process.exit(0)
const plan = JSON.parse(fs.readFileSync('assistant.json', 'utf8'))
const thread = { id: '00000000-0000-4000-8000-0000000000aa' }
const turn = { id: 'turn', status: 'completed' }
const emit = (message) => console.log(JSON.stringify(message))
const call = (id, tool, args) =>
  emit({
    id,
    method: 'item/tool/call',
    params: { threadId: thread.id, turnId: turn.id, tool, arguments: args },
  })
const finish = () => {
  const item = { type: 'agentMessage', text: JSON.stringify(plan.answer) }
  emit({ method: 'item/completed', params: { threadId: thread.id, turnId: turn.id, item } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn } })
}
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (!method && id === 9001) {
    fs.appendFileSync('fields.log', 'entered\n')
    if (!plan.hang) call(9002, 'report_form_field', { number: 1, state: 'filled' })
    return
  }
  if (!method && id === 9002) return finish()
  if (id === undefined) return
  emit({ id, result: { thread, turn, isolatedDynamicTools: true } })
  if (method !== 'turn/start') return
  fs.appendFileSync('turns.log', params.clientUserMessageId + '\n')
  if (plan.fill) call(9001, 'approved_form_answers', { url: plan.fill })
  else if (!plan.hang) finish()
})
`

async function app(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-request-'))
  syntheticFiles(root)
  const file = join(root, 'data/pikku.db')
  const seeded = await syntheticDatabase(file, root)
  // Only this test's own work may run.
  seeded.exec(`delete from job_applier_codex_runs; delete from workflow_step;
    delete from workflow_runs; update job_applier_companies set research_due=null;
    delete from job_applier_submissions; delete from job_applier_catalog_rows;
    delete from job_applier_catalog_sync; pragma busy_timeout=5000`)
  seeded.close()
  const db = createBunSqliteKysely<DB>({ filename: file })
  await sql`pragma busy_timeout=5000`.execute(db)
  const paths = jobApplierPaths(root)
  const store = localSheetStore(db, undefined, paths)
  const assistantFile = join(root, 'stand-in-assistant')
  writeFileSync(assistantFile, standIn, { mode: 0o700 })
  const assistant = (plan: object) => writeJson(join(root, 'assistant.json'), plan)
  let child: ChildProcess | undefined
  let output = ''
  t.after(async () => {
    child?.kill('SIGKILL')
    await pause(100)
    await db.destroy()
    rmSync(root, { recursive: true, force: true })
  })
  const log = (name: string) => {
    const path = join(root, name)
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []
  }
  const until = async <T>(what: string, check: () => Promise<T>, seconds = 25) => {
    for (let i = 0; i < seconds * 10; i++) {
      const found = await check()
      if (found) return found
      await pause(100)
    }
    assert.fail('Timed out waiting for ' + what + '\n' + output.slice(-6000))
  }
  const post = async (path: string, body: unknown) => {
    const origin = 'http://127.0.0.1:' + /READY (\d+)/.exec(output)![1]
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  return {
    db,
    store,
    paths,
    assistant,
    until,
    post,
    turns: () => log('turns.log'),
    fields: () => log('fields.log'),
    output: () => output,
    async start({
      dieAt,
      checkOften = true,
      preview,
    }: { dieAt?: string; checkOften?: boolean; preview?: boolean } = {}) {
      output = ''
      writeJson(join(root, 'host.json'), { dieAt, checkOften })
      const started = spawn(
        process.execPath,
        ['--no-env-file', join(import.meta.dirname, 'fixtures/request-host.ts')],
        {
          cwd: root,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            HOME: root,
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            JOB_APPLIER_ROOT: root,
            PIKKU_DATA_DIR: join(root, 'data'),
            BETTER_AUTH_SECRET: 'synthetic-secret-for-tests-only-00000000',
            JOB_APPLIER_CODEX_BIN: assistantFile,
            ...(preview && { JOB_APPLIER_PREVIEW: '1' }),
          },
        },
      )
      child = started
      started.stdout.on('data', (chunk) => (output += chunk))
      started.stderr.on('data', (chunk) => (output += chunk))
      await until('the server', async () => /READY \d+/.test(output) || started.signalCode)
    },
    async died() {
      await until('the crash', async () => child!.signalCode === 'SIGKILL')
    },
    async kill() {
      child!.kill('SIGKILL')
      await until('the kill', async () => child!.signalCode === 'SIGKILL')
    },
    /** A dead process's leases last up to a minute. Skip that wait, except where it is the test. */
    async skipLeases() {
      await sql`update workflow_step set lease_expires_at=1 where lease_expires_at is not null`.execute(
        db,
      )
      await sql`update pikku_lease set expires_at=1`.execute(db)
    },
    /** A review requested the way the app does it. */
    async askReview() {
      const review = await post('/editor/assessment/request', {
        jobId: '42',
        document: 'eu',
        version: 'a'.repeat(64),
        text: 'Led teams.',
        criteria: [{ text: 'Lead', quote: 'Lead', group: 'core' }],
      })
      assert.equal(review.status, 200, JSON.stringify(review.body))
      return { jobId: '42', document: 'eu' as const, requestId: review.body.review.revision }
    },
    async ends(ticket: Pick<Run, 'jobId' | 'requestId'>, seconds?: number) {
      await until(
        'the outcome',
        async () => {
          const { state } = await status(db, ticket)
          const live = await db
            .selectFrom('workflowRuns')
            .select('workflowRunId')
            .where('workflow', '=', 'dispatchCodex')
            .where('status', '=', 'running')
            .execute()
          return !['queued', 'running'].includes(state) && !live.length
        },
        seconds,
      )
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
      const jobId = '42'
      const capture = { url: page, fields: [{ label: 'Years', kind: 'number', required: false }] }
      const form = await captureSubmissionForm(store, CaptureInput.parse({ jobId, capture }), paths)
      const { fields } = await getSubmissionForm(store, jobId, form.formId, paths)
      const meta = {
        jobId,
        formId: form.formId,
        questionId: fields[0].questionId,
        scope: 'job' as const,
      }
      const draft = await reviseSubmissionAnswer(
        store,
        { ...meta, action: 'save', answer: '7' },
        paths,
      )
      const approved = await reviseSubmissionAnswer(
        store,
        { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
        paths,
      )
      const { version } = (await readTracker(db, store, paths)).jobs.find((j) => j.id === jobId)!
      const { action } = await updateTracker(
        db,
        store,
        { jobId, version, request: 'fill', formId: form.formId, answerIds: [approved.answerId] },
        paths,
      )
      await due(action!.requestId)
      return action!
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

const slow = { timeout: 240_000 }

for (const { at, turns, answer = captured, state = 'done' } of [
  { at: 'claimAssistantTurn:after', turns: 1 },
  { at: 'askAssistantOnce:after', turns: 2 },
  { at: 'saveAssistantResult:before', turns: 1 },
  { at: 'saveAssistantResult:after', turns: 1 },
  {
    at: 'settleAssistantTurn:after',
    turns: 1,
    answer: { ...captured, title: 'Other' },
    state: 'blocked',
  },
  { at: 'publishCodexOutcome:after', turns: 1 },
])
  void test('the app dies at ' + at, slow, async (t) => {
    const host = await app(t)
    host.assistant({ answer })
    const ticket = await host.capture()
    await host.start({ dieAt: at })
    await host.died()
    await host.skipLeases()
    await host.start()
    const row = await host.ends(ticket)
    assert.equal(row.state, state)
    assert.equal(host.turns().length, turns)
    assert.deepEqual(await host.events(ticket.requestId), [state + ':' + turns])
    // A lost turn fails its run, and the request's next run asks once more.
    const lost = turns > 1 ? ['failed'] : []
    assert.deepEqual(await host.runs(), [...lost, state === 'done' ? 'completed' : 'failed'])
    assert.equal((await host.job()).pages, state === 'done' ? 1 : 0)
  })

void test(
  'a killed form fill is blocked, never asked again, and shown as failed',
  slow,
  async (t) => {
    const host = await app(t)
    host.assistant({ fill: page, hang: true })
    const ticket = await host.fill()
    await host.start()
    await host.until('the field', async () => host.fields().length)
    await host.kill()
    await host.skipLeases()
    await host.start()
    const row = await host.ends(ticket)
    assert.equal(row.state, 'blocked')
    assert.equal(row.reason, 'interrupted')
    assert.equal(host.turns().length, 1)
    assert.deepEqual(await host.runs(), ['failed', 'failed'])
    assert.ok((await host.steps()).includes('Ask the assistant failed'))
    assert.deepEqual(await host.events(ticket.requestId), ['blocked:1'])
  },
)

void test(
  'a filled page whose record was lost is recorded without a second fill',
  slow,
  async (t) => {
    const host = await app(t)
    host.assistant({ fill: page, answer: { review: true, valid: true, nextAction: 'submit' } })
    const ticket = await host.fill()
    await host.start({ dieAt: 'saveAssistantResult:before' })
    await host.died()
    await host.skipLeases()
    await host.start()
    assert.equal((await host.ends(ticket)).state, 'done')
    assert.equal(host.turns().length, 1)
    assert.match((await host.job()).lastAction, /Ready to submit/)
  },
)

void test('a killed review resumes once, with the real lease and schedule', slow, async (t) => {
  const host = await app(t)
  host.assistant({ hang: true })
  const ticket = await host.review()
  await host.start({ checkOften: false })
  await host.until('the turn', async () => host.turns().length, 70)
  await host.kill()
  host.assistant({ answer: reviewed })
  const from = Date.now()
  await host.start({ checkOften: false })
  assert.equal((await host.ends(ticket, 140)).state, 'done')
  t.diagnostic('recovered after ' + Math.round((Date.now() - from) / 1000) + ' s')
  assert.equal(host.turns().length, 2)
  assert.equal(readReview(ticket, host.paths).review?.pending, false)
  assert.deepEqual(await host.runs(), ['failed', 'completed'])
})

void test('a review killed twice is blocked', slow, async (t) => {
  const host = await app(t)
  host.assistant({ hang: true })
  const ticket = await host.review()
  for (const count of [1, 2]) {
    await host.start()
    await host.until('turn ' + count, async () => host.turns().length === count)
    await host.kill()
    await host.skipLeases()
  }
  await host.start()
  const row = await host.ends(ticket)
  assert.equal(row.state, 'blocked')
  assert.equal(row.reason, 'interrupted')
  assert.equal(host.turns().length, 2)
})

void test('a second request for a job waits, and a cancel frees the job', slow, async (t) => {
  const host = await app(t)
  host.assistant({ hang: true })
  const first = await host.capture()
  await host.start()
  await host.until('the turn', async () => host.turns().length)
  host.assistant({ answer: reviewed })
  const second = await host.askReview()
  await host.until('the wait', async () =>
    (await host.steps()).includes('Wait for this job #1 wait scheduled'),
  )
  assert.equal((await status(host.db, second)).state, 'queued')
  assert.equal(host.turns().length, 1)
  const { version } = await host.job()
  const cancel = await host.post('/editor/tracker/change', {
    jobId: '42',
    version,
    finish: { token: first.requestId, result: 'Cancelled' },
  })
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body))
  assert.equal((await status(host.db, first)).state, 'cancelled')
  assert.equal((await host.ends(second, 40)).state, 'done')
  assert.equal((await lookup(host.db, first))!.state, 'cancelled')
  assert.equal(host.turns().length, 2)
})

void test('requests made in the app start at once', slow, async (t) => {
  const host = await app(t)
  host.assistant({ answer: captured })
  await host.start()
  const { version } = await host.job()
  const change = await host.post('/editor/tracker/change', {
    jobId: '42',
    version,
    request: 'capture',
  })
  assert.equal(change.status, 200, JSON.stringify(change.body))
  const { requestId } = await host.db
    .selectFrom('jobApplierCodexRuns')
    .select('requestId')
    .executeTakeFirstOrThrow()
  assert.equal((await host.ends({ jobId: '42', requestId })).state, 'done')
  host.assistant({ answer: reviewed })
  assert.equal((await host.ends(await host.askReview())).state, 'done')
  assert.deepEqual(await host.runs(), ['completed', 'completed'])
})

void test('a request saved before the app died is started once', slow, async (t) => {
  const host = await app(t)
  host.assistant({ answer: captured })
  const ticket = await host.capture()
  assert.deepEqual(await host.runs(), [])
  await host.start()
  assert.equal((await host.ends(ticket)).state, 'done')
  assert.equal(host.turns().length, 1)
  assert.equal((await host.runs()).length, 1)
})

void test('rows from the earlier version finish or are settled', slow, async (t) => {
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
  for (const row of Object.values(rows)) await host.ends(row, 45)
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
  { step: undefined, state: 'queued', kind: 'capture', expected: 'done', turns: 1 },
  { step: 'running', state: 'running', kind: 'capture', expected: 'done', turns: 1 },
  { step: 'running', state: 'running', kind: 'fill', expected: 'blocked', turns: 0 },
  { step: 'succeeded', state: 'done', kind: 'capture', expected: 'done', turns: 0 },
] as const)
  void test(
    `an unfinished old run, ${kind} ${state}, step ${step ?? 'not begun'}`,
    slow,
    async (t) => {
      const host = await app(t)
      host.assistant({ answer: captured })
      const ticket = await (kind === 'fill' ? host.fill() : host.capture())
      await host.db
        .updateTable('jobApplierCodexRuns')
        .set({ state, attempts: state === 'queued' ? 0 : 1 })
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
      if (step) {
        const name = 'Run and verify the requested Codex turn'
        await sql`insert into workflow_step(workflow_step_id,workflow_run_id,step_name,rpc_name,data,status,result,retries,current_attempt,lease_expires_at,created_at,updated_at)
        values('old-step','old-run',${name},'runCodexTurn',${input},${step},${step === 'succeeded' ? '{"state":"done"}' : null},0,1,1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`.execute(
          host.db,
        )
        await sql`insert into workflow_step_history(history_id,workflow_step_id,status,attempt,created_at)
        values('old-history','old-step',${step},1,'2026-01-01T00:00:00.000Z')`.execute(host.db)
      }
      await host.start()
      const row = await host.ends(ticket, 40)
      assert.equal(row.state, expected, host.output())
      assert.equal(host.turns().length, turns)
      assert.equal((await host.events(ticket.requestId)).length, 1)
    },
  )

void test('a request is never taken from a run that is still going', slow, async (t) => {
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

void test('preview neither resumes a copied run nor starts a saved request', slow, async (t) => {
  const host = await app(t)
  host.assistant({ hang: true })
  await host.capture()
  await host.start()
  await host.until('the turn', async () => host.turns().length)
  await host.kill()
  await host.skipLeases()
  const rows = async () => ({
    requests: await host.db.selectFrom('jobApplierCodexRuns').selectAll().execute(),
    runs: await host.db.selectFrom('workflowRuns').selectAll().execute(),
    steps: await host.steps(),
  })
  const before = await rows()
  await host.start({ preview: true, checkOften: false })
  await pause(8000)
  const { version } = await host.job()
  const refused = await host.post('/editor/tracker/change', {
    jobId: '42',
    version,
    request: 'lead',
  })
  assert.equal(refused.status, 423)
  assert.deepEqual(await rows(), before)
  assert.equal(host.turns().length, 1)
})
