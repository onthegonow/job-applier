// The tests that kill the real server. In the first, a LinkedIn message and a Sheets write are under way at
// that moment, and a form fill waits for the one browser seat that the message has. Neither of the
// first two may happen again, and the fill must still happen, once. The other moments a crash can
// strike, such as inside the form, are covered in this process by outreach-crash, recover and
// sheet-sync.
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { sql } from 'kysely'
import { lookup } from '../../src/job-applier/codex-queue.js'
import { QuestionHeaders } from '../../src/job-applier/forms.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { account, lead } from '../lib/fixtures/areas/outreach.js'
import { liveApp } from '../lib/fixtures/live-app.js'
import { until } from '../lib/fixtures/until.js'
import { approvedFill, page } from './fixtures/approved-fill.js'

const alex = lead('alex', 'queued')
const header = 'Requirement ID,Requirement,Category,Job IDs,Source quotes,Source URLs,Last seen'

// Presses Send or enters a field, logs it, and then says nothing more.
const assistant = `
const fs = require('node:fs')
if (process.argv[2] === 'archive') process.exit(0)
const log = (name, line) => fs.appendFileSync(name, line + '\\n')
const thread = { id: '00000000-0000-4000-8000-0000000000aa' }
const turn = { id: 'turn', status: 'completed' }
const emit = (message) => console.log(JSON.stringify(message))
const waiting = new Map()
let last = 1000
const call = (tool, args) =>
  new Promise((done) => {
    waiting.set(++last, done)
    const params = { threadId: thread.id, turnId: turn.id, tool, arguments: args }
    emit({ id: last, method: 'item/tool/call', params })
  })
async function send(prompt) {
  const [target] = JSON.parse(prompt.slice(prompt.lastIndexOf('Targets ') + 8))
  const { revision, id: profile, account } = target
  const step = (action, more) =>
    call('outreach_checkpoint', {
      revision, profile, account, action,
      entry: 'first-degree-chat', relationship: 'first', surface: 'direct-chat', ...more,
    })
  const { text } = JSON.parse((await step('claim')).contentItems[0].text)
  const seen = JSON.parse((await step('verify', { observedText: text })).contentItems[0].text)
  if (seen.sendAllowed) log('sends.log', text)
}
async function fill() {
  await call('approved_form_answers', { url: '${page}' })
  log('fields.log', 'entered')
}
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (!method) return waiting.get(id)?.(result)
  if (id === undefined) return
  // The app starts no turn until the assistant says the app's own tools are off in it.
  if (method === 'mcpServerStatus/list') return emit({ id, result: { data: [] } })
  emit({ id, result: { thread, turn } })
  if (method !== 'turn/start') return
  log('turns.log', 'turn')
  const prompt = params.input[0].text
  void (prompt.includes('Only process supplied recipients') ? send(prompt) : fill())
})
`

void test(
  'a killed server repeats no message, form entry or Sheets write',
  { timeout: 60_000 },
  async (t) => {
    const app = await liveApp(t, assistant)
    const { root, db, paths } = app
    const put = (name: string, value: unknown) =>
      writeFileSync(join(root, name), JSON.stringify(value))
    put('local/outreach/queue.json', {
      // LinkedIn was just looked at, so no look at it is due in between.
      boards: { '43': { account, checked: Date.now(), leads: [alex] } },
      deadline: 1,
    })
    put('local/sheet.json', { spreadsheet: 'synthetic-sheet' })
    put('google.json', {
      'Job Requirements': [
        header.split(','),
        ['synthetic-requirement', 'Sheet', 'qualification', '42', '[]', '[]', '2026-01-01'],
      ],
      'Application Submission Questions': [QuestionHeaders],
    })
    put('hang', true)
    await sql`update job_applier_applications set data_json=json_set(data_json,
    '$.applied','2026-01-01','$.status','Applied') where job_id='43'`.execute(db)
    const ticket = await approvedFill(db, localSheetStore(db, undefined, paths), paths)
    // The schedule leaves a new request to the page that made it for 15 seconds.
    const due = () => db.updateTable('jobApplierCodexRuns').set({ updatedAt: 1 }).execute()
    const effects = () => ['sends', 'fields', 'writes'].map((name) => app.log(name + '.log').length)
    const state = async () => {
      const lead = await db.selectFrom('jobApplierOutreachLeads').select('state').executeTakeFirst()
      const { rows } = await sql<{
        open: number
      }>`select count(*) open from job_applier_catalog_rows
      where record_id='synthetic-requirement' and cells_json is not baseline_json`.execute(db)
      return [lead?.state, (await lookup(db, ticket))?.state, rows[0].open]
    }
    // The run that keeps approved résumé lines waits 30 seconds after launch and acts on nothing
    // outside the app.
    const running = async () =>
      (
        await db
          .selectFrom('workflowRuns')
          .select('workflow')
          .where('status', '=', 'running')
          .where('workflow', '!=', 'keepApprovedLines')
          .execute()
      ).map(({ workflow }) => workflow)
    // The fill's run asks for the seat every 15 seconds. This is the wait before its next look.
    const wait = () =>
      db
        .selectFrom('workflowStep')
        .select('workflowStepId')
        .where('stepName', 'like', 'Wait for this job%')
        .where('status', '=', 'scheduled')
    /** Has the fill's wait count from `ms` after now. */
    const waitFrom = (ms: number) =>
      db
        .updateTable('workflowStep')
        .set({ updatedAt: new Date(Date.now() + ms).toISOString() })
        .where('workflowStepId', 'in', wait())
        .execute()
    const fills = () =>
      db
        .selectFrom('workflowRuns')
        .select('status')
        .where('workflow', '=', 'dispatchCodex')
        .execute()

    await app.start()
    app.check()
    await app.post('/job-applier/sheet-sync', {})
    await until('the message and the Sheets write', () => effects()[0] && effects()[2], 10_000)
    await due()
    app.check()
    await until('the fill to wait for the browser', () => wait().executeTakeFirst(), 10_000)
    assert.deepEqual(await state(), ['sending', 'queued', 1])
    // The fill must not look again before the schedules have settled the rest, however slow
    // this machine is.
    await app.kill()
    await app.lapse()
    await waitFrom(3_600_000)
    rmSync(join(root, 'hang'))
    await app.start()
    // Runs the schedules twice, until they have left this and nothing but `live` is running.
    const settle = async (expected: unknown[], live: string) => {
      await until('the lost runs', async () => (await running()).join() === live, 10_000)
      for (let round = 0; round < 2; round++) {
        await due()
        app.check()
        await until(
          'the schedules',
          async () =>
            JSON.stringify(await state()) === JSON.stringify(expected) &&
            (await running()).join() === live,
          10_000,
        )
      }
    }
    // Pikku fails the two runs that were inside a step. The fill's run lives, but the dead
    // message's run still had the seat when it looked. The schedules settle what was left.
    await settle(['uncertain', 'queued', 0], 'dispatchCodex')
    assert.deepEqual(effects(), [1, 0, 1])
    // Its wait is over, which Pikku's own sweep finds. The seat that died with the server is free,
    // so the fill is entered now, once, by the run that waited for it.
    await waitFrom(-3_600_000)
    app.check()
    await until('the fill', () => effects()[1], 10_000)
    assert.deepEqual(await state(), ['uncertain', 'running', 0])
    assert.deepEqual(await fills(), [{ status: 'running' }])
    assert.deepEqual(effects(), [1, 1, 1])
    assert.equal(app.log('turns.log').length, 2)
  },
)

// Answers the third time it is asked. Before that it says nothing until the app is gone.
const slowAssistant = `
const fs = require('node:fs')
if (process.argv[2] !== 'app-server') process.exit(0)
const emit = (message) => console.log(JSON.stringify(message))
const threadId = '00000000-0000-4000-8000-0000000000aa'
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'account/read') return emit({ id, result: { account: { type: 'chatgpt' } } })
  const turn = { id: 'turn', status: 'completed' }
  emit({ id, result: { thread: { id: threadId }, turn, isolatedDynamicTools: true, data: [] } })
  if (method !== 'turn/start' || !params.input[0].text.includes('synthetic check')) return
  fs.appendFileSync('asked.log', 'asked\\n')
  if (fs.readFileSync('asked.log', 'utf8').trim().split('\\n').length < 3) return
  const item = { type: 'agentMessage', text: '{"sum":42}' }
  emit({ method: 'item/completed', params: { threadId, turnId: turn.id, item } })
  emit({ method: 'turn/completed', params: { threadId, turn } })
})
`

void test(
  'a question to the assistant goes on by itself after the server is killed twice in it',
  { timeout: 60_000 },
  async (t) => {
    const app = await liveApp(t, slowAssistant)
    await app.start()
    await app.post('/assistant/setup', { check: 'codex' })
    const runs = () =>
      app.db
        .selectFrom('workflowRuns')
        .select(['workflowRunId', 'status'])
        .where('workflow', '=', 'checkAssistant')
        .execute()
    const asked = (times: number) =>
      until('question ' + times, () => app.log('asked.log').length === times, 10_000)
    await asked(1)
    const [{ workflowRunId }] = await runs()
    for (const times of [2, 3]) {
      await app.kill()
      await app.lapse()
      await app.start()
      await asked(times)
    }
    await until('the end', async () => (await runs())[0].status !== 'running', 10_000)
    assert.deepEqual(await runs(), [{ workflowRunId, status: 'completed' }])
  },
)
