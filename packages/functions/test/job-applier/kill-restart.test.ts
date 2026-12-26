// The one test that kills the real server. A LinkedIn message, a form fill and a Sheets write are
// all under way at that moment, and none of them may happen again. The other moments a crash can
// strike are covered in this process by outreach-crash, recover and sheet-sync.
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { sql } from 'kysely'
import { lookup } from '../../src/job-applier/codex-queue.js'
import { QuestionHeaders } from '../../src/job-applier/forms.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { liveApp } from '../lib/fixtures/live-app.js'
import { until } from '../lib/fixtures/until.js'
import { approvedFill, page } from './fixtures/approved-fill.js'

const account = 'https://www.linkedin.com/in/synthetic-me/'
const alex = {
  id: 'https://www.linkedin.com/in/alex/',
  name: 'alex',
  role: 'Recruiter',
  mutuals: null,
  connection: 'connected',
  text: 'Hello alex',
  state: 'queued',
  revision: '00000000-0000-4000-8000-000000000031',
}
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
    put('local/outreach/queue.json', { boards: { '43': { account, leads: [alex] } }, deadline: 1 })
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
    const busy = async () =>
      (
        await db
          .selectFrom('workflowRuns')
          .select('workflow')
          .where('status', '=', 'running')
          .execute()
      ).length

    await due()
    await app.start()
    app.check()
    await app.post('/job-applier/sheet-sync', {})
    await until('all three effects', () => effects().every(Boolean), 10_000)
    assert.deepEqual(await state(), ['sending', 'running', 1])
    await app.kill()
    await app.lapse()
    rmSync(join(root, 'hang'))
    await app.start()
    await until('the lost runs', async () => !(await busy()), 10_000)
    // Pikku failed the runs. The schedules settle what they left.
    for (let round = 0; round < 2; round++) {
      await due()
      app.check()
      await until(
        'the schedules',
        async () =>
          JSON.stringify(await state()) === '["uncertain","blocked",0]' && !(await busy()),
        10_000,
      )
    }
    assert.deepEqual(effects(), [1, 1, 1])
    assert.equal(app.log('turns.log').length, 2)
  },
)
