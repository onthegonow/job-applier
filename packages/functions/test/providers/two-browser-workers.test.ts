// The test to pass before `browserSeatCount` is raised: two workers fill in two jobs' forms at the
// same time, in two tabs of one headless browser, on made-up pages.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { lookup } from '../../src/job-applier/codex-queue.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { chromiumArgs, chromiumOverride } from '../../src/job-applier/storage.js'
import { setBrowserSeatsForTests } from '../../src/providers/contract.js'
import { chooseAssistant } from '../../src/providers/settings.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { approvedFill } from '../job-applier/fixtures/approved-fill.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { claudeHasPlugin } from './assistant-server.test.js'

const forms = [
  { jobId: '42', url: 'https://example.org/apply', answer: '7' },
  { jobId: '43', url: 'https://example.org/other', answer: '9' },
]

void test('two browser workers keep to their own tabs, and a lost one frees its seat', async (t) => {
  setBrowserSeatsForTests(2)
  t.after(() => setBrowserSeatsForTests(null))
  const app = await localApp(t, { synthetic: true, env: { JOB_APPLIER_CLAUDE_APP: tmpdir() } })
  const { db, paths } = app
  const catalog = join(paths.opportunities, 'jobs.json')
  const jobs = JSON.parse(readFileSync(catalog, 'utf8'))
  jobs['43'] = { ...jobs['42'], id: '43', url: 'https://linkedin.com/jobs/view/43/' }
  writeFileSync(catalog, JSON.stringify(jobs))
  await db.deleteFrom('jobApplierCatalogRows').execute()
  claudeHasPlugin()
  chooseAssistant('claude')
  const store = localSheetStore(db, undefined, paths)
  const requests: Awaited<ReturnType<typeof approvedFill>>[] = []
  for (const form of forms) requests.push(await approvedFill(db, store, paths, form))
  await db
    .updateTable('jobApplierCodexRuns')
    .set({ updatedAt: Date.now() - 60_000 })
    .execute()
  await app.start()
  await app.schedule('startSavedRequests')
  const queue = taskQueue(db)
  await until('two tasks at once', async () => (await queue.waiting()).length === 2)

  // The same browser the résumé printer finds, headless and with an empty profile.
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const browser = await chromium.launch({
    executablePath:
      chromiumOverride() ??
      (!existsSync(chromium.executablePath()) && existsSync(chrome) ? chrome : undefined),
    args: chromiumArgs(),
  })
  t.after(() => browser.close())
  const context = await browser.newContext()
  await context.route('**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<label>Years <input></label>' }),
  )
  /** A worker as the plugin starts one: a claim, a tab, and calls that carry the claim. */
  const worker = async ({ requestId: taskId }: { requestId: string }, { url }: { url: string }) => {
    const claim = () =>
      app.rpc().invoke('claimAssistantTask', {
        taskId,
        sessionId: 'one session',
        worker: 'job-applier:browser-worker',
      })
    const { claimToken } = (await claim()).claim!
    const tab = await context.newPage()
    await tab.goto(url)
    const step = (name: string, input: Record<string, unknown>) =>
      app.rpc().invoke('answerAssistantTaskStep', { taskId, claimToken, name, input })
    const answer = '{"review":true,"valid":true,"nextAction":"submit"}'
    return {
      tab,
      step,
      value: () => tab.locator('input').inputValue(),
      submit: () => queue.submit(taskId, claimToken, answer),
    }
  }
  const [lost, other] = await Promise.all(requests.map((each, i) => worker(each, forms[i])))
  const third = 'third'
  await queue.offer({
    taskId: third,
    provider: 'claude',
    kind: 'browser.read',
    prompt: 'synthetic',
    schema: {},
    deadlineMs: 60_000,
  })
  assert.equal(await queue.claim(third, 'early'), null, 'both seats are taken')

  // In the other one's tab a worker is told to stop, and gets no answer to type.
  assert.deepEqual(await lost.step('approved_form_answers', { url: other.tab.url() }), {
    live: true,
    answer: { stop: true, blocked: 'tab' },
  })
  // Both have a field to fill in before either types.
  const given = await Promise.all(
    [lost, other].map(({ step, tab }) => step('approved_form_answers', { url: tab.url() })),
  )
  await Promise.all(
    [lost, other].map(({ tab }, i) =>
      tab.locator('input').fill((given[i].answer as { action: { answer: string } }).action.answer),
    ),
  )
  assert.deepEqual([await lost.value(), await other.value()], ['7', '9'])

  // One worker is gone. Its time runs out, its seat is free, and the other goes on.
  await db
    .updateTable('jobApplierAssistantTasks')
    .set({ claimMs: 0 })
    .where('taskId', '=', requests[0].requestId)
    .execute()
  await until('the free seat', () => queue.claim(third, 'worker'))
  assert.equal((await lost.step('report_form_field', { number: 1, state: 'filled' })).live, false)
  const reported = await other.step('report_form_field', { number: 1, state: 'filled' })
  assert.deepEqual(reported, { live: true, answer: { done: true } })
  assert.equal((await other.submit()).result, 'accepted')
  const state = async (i: number) => (await lookup(db, requests[i]))!
  await until('both outcomes', async () =>
    [await state(0), await state(1)].every((row) => row.state !== 'running'),
  )
  assert.deepEqual([(await state(0)).state, (await state(0)).reason], ['blocked', 'interrupted'])
  assert.equal((await state(1)).state, 'done')
  assert.deepEqual([await lost.value(), await other.value()], ['7', '9'])
  assert.deepEqual(
    [lost.tab.url(), other.tab.url()],
    forms.map(({ url }) => url),
  )
})
