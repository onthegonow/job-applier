import { test, type Mock } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { BugReportInput, SendBugReportInput } from '../../src/functions/app/bug-report.function.js'
import { bugReport, goals, logTail } from '../../src/job-applier/bug-report.js'
import { installedVersion } from '../../src/job-applier/updates.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { setup } from '../lib/fixtures/harness.js'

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

void test('the details hold names and codes from the app and no private text', async (t) => {
  const { kysely, services, start, settled } = await setup(t, async () => {
    throw Object.assign(new Error(everything), { code: 'UNKNOWN_OUTCOME', stack: everything })
  })
  const { runId } = await start()
  await settled()
  const input = JSON.stringify({ text: everything }) as never
  await kysely.updateTable('workflowRuns').set({ input, output: input }).execute()
  const report = await bugReport(services, { goal: 'form', runId })
  for (const secret of secrets) assert.ok(!JSON.stringify(report).includes(secret), secret)
  const { details } = report
  assert.equal(details.split('\n')[0], `Job Applier: ${installedVersion}`)
  assert.match(details, /^macOS: (?:[\d.]+|unknown)$/m)
  assert.match(details, /^Assistant: [a-z]+(?:, [a-z_]+){0,2}$/m)
  assert.match(details, /^Workflow: dispatchCodex$/m)
  assert.match(details, /^Step: claimAssistantTurn$/m)
  assert.match(details, /^Doing: Filling an application form$/m)
  assert.match(details, /^Error code: UNKNOWN_OUTCOME$/m)
  assert.match(details, /^ {2}\S+Z dispatchCodex \/ claimAssistantTurn \/ UNKNOWN_OUTCOME$/m)
  const { reportKey } = report
  const text = 'It stopped'
  assert.ok(SendBugReportInput.safeParse({ reportId: randomUUID(), text, reportKey }).success)
})

void test('an error code or name that is really text is left out', async (t) => {
  let planted = ''
  const { services, start, settled } = await setup(t, async () => {
    throw Object.assign(new Error('x'), { code: planted, name: planted })
  })
  const texts = ['Robin Example', 'robin@example.org', '/Users/robin', 'x\nCc: a@b.c']
  for (const [i, text] of texts.entries()) {
    planted = text
    const requestId = `00000000-0000-4000-8000-00000000000${i}`
    const { runId } = await start(undefined, { jobId: String(i), requestId })
    await settled()
    const report = await bugReport(services, { goal: 'other', runId })
    assert.match(report.details, /^Error code: none$/m)
    assert.ok(!JSON.stringify(report).includes(planted), planted)
  }
})

void test('only error names, system codes and places in the server are read from its log', () => {
  const frame = '    at openDatabase (/$bunfs/root/pikku-server:54:19771)'
  const log = [
    `INFO: Matched route for ${everything}`,
    `ERROR: ${everything}`,
    `[trace-1] WARN: Could not read Robin.pdf TypeError: ENOENT, open '/Users/robin/Resume.pdf'`,
    `STACK: ConflictError: SQLITE_BUSY ${everything}`,
    frame,
    '    at robin (/Users/robin/secret.ts:1:2)',
    'Dear hiring team TypeError',
  ]
  assert.deepEqual(logTail(log.join('\n')), [
    'ERROR',
    'WARN TypeError ENOENT',
    'STACK ConflictError SQLITE_BUSY',
    '  at openDatabase:54:19771',
  ])
  assert.equal(logTail(Array(100).fill(frame).join('\n')).length, 30)
})

void test('a report that cannot be sent is kept, sent again by its workflow, and arrives once', async (t) => {
  const app = await localApp(t)
  await app.start('15min')
  const arrived: { url: string; body: unknown }[] = []
  let answer = async () => new Response('', { status: 502 })
  // The fixture has replaced it already. A second mock would outlive this test.
  const network = globalThis.fetch as unknown as Mock<typeof fetch>
  network.mock.mockImplementation((async (url: URL, init: RequestInit) => {
    arrived.push({ url: String(url), body: JSON.parse(String(init.body)) })
    return answer()
  }) as never)
  const row = () => app.db.selectFrom('jobApplierBugReports').selectAll().executeTakeFirst()
  const reportId = randomUUID()
  const report = { reportId, text: 'It stopped', details: 'Job Applier: 1', reportKey: '1/a/b/c' }
  assert.deepEqual(await app.post('/editor/bug-report/send', report), { sent: false })
  assert.deepEqual(await app.post('/editor/bug-report/send', report), { sent: false })
  assert.equal((await row())?.body, 'It stopped\n\nJob Applier: 1')
  const runs = await app.runs.listRuns({ workflowName: 'resendBugReport' })
  assert.equal(runs.length, 1, 'both sends share one delivery')

  // The app ends while the report waits. The answer to the send that follows gets lost.
  await until('the workflow tried', () => arrived.length >= 3)
  await app.kill()
  answer = async () => {
    answer = async () => Response.json({ received: true })
    throw new Error('The connection broke')
  }
  await app.start()
  await app.schedule('resendBugReports')
  await until('the report arrived', async () => (await row())?.sentMs)
  const sent = await row()
  assert.equal(sent?.body, null, 'nothing is kept once it has arrived')
  for (const { url, body } of arrived) {
    assert.equal(url, 'https://updates.benpollack.tech/v1/bug-reports')
    assert.deepEqual(body, { id: reportId, body: 'It stopped\n\nJob Applier: 1' })
  }
  const total = arrived.length
  await app.schedule('resendBugReports')
  assert.deepEqual(await app.post('/editor/bug-report/send', report), { sent: true })
  assert.equal(arrived.length, total, 'a report that arrived is never sent again')
  assert.ok((await bugReport(app.services(), {})).alreadySent === false)
})

void test('a caller can only choose a listed goal, and cannot add text to the details', () => {
  assert.equal(BugReportInput.safeParse({ goal: everything }).success, false)
  assert.deepEqual(BugReportInput.shape.goal.unwrap().options, Object.keys(goals))
  assert.deepEqual(BugReportInput.parse({ goal: 'other', details: everything }), { goal: 'other' })
  const report = { reportId: randomUUID(), text: 'x' }
  assert.equal(SendBugReportInput.safeParse({ ...report, reportKey: everything }).success, false)
  assert.equal(SendBugReportInput.safeParse({ ...report, text: '  ' }).success, false)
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
