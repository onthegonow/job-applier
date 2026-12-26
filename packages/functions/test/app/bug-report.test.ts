import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BugReportInput, BugReportedInput } from '../../src/functions/app/bug-report.function.js'
import { bugReport, goals, markSent } from '../../src/job-applier/bug-report.js'
import { installedVersion } from '../../src/job-applier/updates.js'
import { setup } from './harness.test.js'

// Everything a report must never hold. All of it is made up.
const secrets = [
  'Robin Example',
  'robin@example.org',
  '+1 555 0100',
  'Example Corp',
  '/Users/robin/Resume.pdf',
  'Led the synthetic migration of nine systems',
  'Dear hiring team',
  'Interviewer: tell me about yourself',
  'sk-synthetic-token',
  'https://jobs.example.org/apply?candidate=17',
]
const everything = secrets.join(' | ')

void test('a report holds names and codes from the app and no private text', async (t) => {
  const { kysely, services, start, settled } = await setup(t, async () => {
    throw Object.assign(new Error(everything), { code: 'UNKNOWN_OUTCOME', stack: everything })
  })
  const { runId } = await start()
  await settled()
  const input = JSON.stringify({ text: everything }) as never
  await kysely.updateTable('workflowRuns').set({ input, output: input }).execute()
  const report = await bugReport(services, { goal: 'form', runId, provider: everything })
  for (const secret of secrets) assert.ok(!JSON.stringify(report).includes(secret), secret)
  assert.equal(report.to, 'jobapplier@benpollack.tech')
  assert.deepEqual(report.body.split('\n').slice(0, 1), [`Version: ${installedVersion}`])
  assert.match(report.body, /^Workflow: dispatchCodex$/m)
  assert.match(report.body, /^Step: claimAssistantTurn$/m)
  assert.match(report.body, /^Assistant: none$/m)
  assert.match(report.body, /^Doing: Filling an application form$/m)
  assert.match(report.body, /^Error code: UNKNOWN_OUTCOME$/m)
  assert.equal(report.body.split('\n').length, 7)
  assert.ok(BugReportedInput.safeParse({ reportKey: report.reportKey }).success)
})

void test('an error code or name that is really text is left out', async (t) => {
  for (const planted of ['Robin Example', 'robin@example.org', '/Users/robin', 'x\nCc: a@b.c']) {
    const { services, start, settled } = await setup(t, async () => {
      throw Object.assign(new Error('x'), { code: planted, name: planted })
    })
    const { runId } = await start()
    await settled()
    const report = await bugReport(services, { goal: 'other', runId })
    assert.match(report.body, /^Error code: none$/m)
    assert.ok(!JSON.stringify(report).includes(planted), planted)
  }
})

void test('the same fault on the same version is reported once', async (t) => {
  const { services } = await setup(t, async () => ({}))
  const first = await bugReport(services, { goal: 'update' })
  assert.equal(first.alreadySent, false)
  await markSent(services, first.reportKey)
  await markSent(services, first.reportKey)
  assert.equal((await bugReport(services, { goal: 'update' })).alreadySent, true)
})

void test('a caller can only choose a listed goal, and cannot add text', () => {
  assert.equal(BugReportInput.safeParse({ goal: everything }).success, false)
  assert.deepEqual(BugReportInput.shape.goal.options, Object.keys(goals))
  assert.deepEqual(BugReportInput.parse({ goal: 'other', details: everything }), { goal: 'other' })
  assert.equal(BugReportedInput.safeParse({ reportKey: everything }).success, false)
})

void test('the skill names the real routes and asks before anything is sent', () => {
  const skill = readFileSync(
    new URL('../../../../job-applier/report-bug/SKILL.md', import.meta.url),
    'utf8',
  )
  const wiring = readFileSync(new URL('../../src/wirings/app.http.ts', import.meta.url), 'utf8')
  for (const [route] of skill.matchAll(/\/editor\/[a-z/-]+/g))
    assert.ok(wiring.includes(`'${route}'`), route)
  assert.match(skill, /Do nothing until they say yes/)
})
