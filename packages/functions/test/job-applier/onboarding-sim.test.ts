// A new person's whole setup, with an invented person and a scripted assistant, over the routes the
// plugin calls. After a change to the guide, run this instead of setting up the app by hand.
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { z } from 'zod'
import { fetch as route } from '#pikku/http'
import type { SearchPriorities } from '../../src/job-applier/search-priorities.schemas.js'
import { chatGptApp, claudeApp } from '../../src/providers/adapters/apps.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { assistantAccess } from '../../src/providers/task-access.js'
import { localApp } from '../lib/fixtures/local-app.js'
import { personas, type Persona } from '../lib/fixtures/onboarding/personas.js'
import {
  asPlugin,
  assistantIds,
  Deviation,
  modelAnswer,
  refusal,
  requireEmpty,
  setUpPerson,
  type Post,
} from '../lib/onboarding-driver.js'
import { claudeHasPlugin, contentIn } from '../providers/assistant-server.test.js'
import { fakeProvider, type FakeReply } from '../providers/fake-provider.js'

/** The app on the Mac of this person, who has both assistants and a browser. */
async function newMac(t: TestContext, persona: Persona, assistant: string) {
  const home = mkdtempSync(join(tmpdir(), 'job-applier-person-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const { path, text, daysOld } of persona.files) {
    const file = join(home, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    const at = Date.now() / 1000 - daysOld * 86_400
    utimesSync(file, at, at)
  }
  const app = await localApp(t)
  await app.start()
  await app.launched()
  const content = contentIn(app.root, { info() {}, error() {}, warn() {}, debug() {} })
  Object.assign(app.services(), { content })
  // Folders that only make the assistants and the browser look installed. Nothing in them starts.
  const there = join(home, 'Applications')
  mkdirSync(there)
  const env = {
    [chatGptApp.override]: there,
    [claudeApp.override]: there,
    JOB_APPLIER_BROWSER_BIN: there,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  }
  setMachineForTests({ env, home, exists: existsSync })
  t.after(() => setMachineForTests(null))
  claudeHasPlugin()
  // ChatGPT answers inside the step that asks it. Claude's tasks wait for the driver's workers.
  if (assistant === chatGptApp.id) {
    const script: FakeReply[] = []
    const provider = fakeProvider(script)
    setProviderForTests({
      ...provider,
      start: async (request) => {
        script[provider.calls.length] = {
          answer: JSON.stringify(modelAnswer(persona, request.prompt)),
        }
        await provider.start(request)
      },
    })
    t.after(() => setProviderForTests(null))
  }
  const post = asPlugin(assistantAccess(), (request) => {
    const { pathname, host } = new URL(request.url)
    const headers = new Headers(request.headers)
    headers.set('Host', host)
    return route(
      new Request(new URL(pathname.replace(/^\/api/, ''), request.url), {
        method: 'POST',
        headers,
        body: request.body,
      }),
    )
  })
  return { ...app, home, content, post }
}

const evenly = { location: 20, role: 20, experienceFit: 20, salary: 20, industry: 20 }

for (const persona of personas)
  for (const assistant of assistantIds)
    void test(`${persona.name} sets up with ${assistant}`, async (t) => {
      const { db, content, home, post } = await newMac(t, persona, assistant)
      await requireEmpty(post)
      const atLaunch = (await db.selectFrom('workflowRuns').select('workflowRunId').execute()).map(
        ({ workflowRunId }) => workflowRunId,
      )
      const { called, thread } = await setUpPerson({ post, persona, assistant, home })

      const bound = await db
        .selectFrom('jobApplierMainThread')
        .select(['assistant', 'thread', 'automation'])
        .executeTakeFirstOrThrow()
      const automation = assistant === chatGptApp.id ? 'simulated-check' : null
      assert.deepEqual(bound, { assistant, thread, automation })
      const { fileKey } = await db
        .selectFrom('jobApplierMainResume')
        .select('fileKey')
        .executeTakeFirstOrThrow()
      assert.deepEqual(await content.listFilesByPrefix('files', 'resumes/'), [fileKey])
      assert.deepEqual(
        await content.readFileAsBuffer({ bucket: 'files', key: fileKey }),
        readFileSync(join(home, persona.resume)),
      )
      assert.equal(called.filter((name) => name === 'saveSearchPriorities').length, 1)

      // Nothing left this Mac: two readings of the résumé, and no other work of any kind.
      // The yes is in use at once; the run that waited for it ends a moment later.
      const readRuns = () =>
        db
          .selectFrom('workflowRuns')
          .select(['workflow', 'status'])
          // How those two wait for their tasks.
          .where('workflow', 'not in', ['waitForTextTask', 'backUpTextTask'])
          .$if(atLaunch.length > 0, (q) => q.where('workflowRunId', 'not in', atLaunch))
          .execute()
      let runs = await readRuns()
      for (let i = 0; i < 1000 && runs.some(({ status }) => status !== 'completed'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        runs = await readRuns()
      }
      assert.deepEqual(runs.map(({ workflow, status }) => `${workflow} ${status}`).sort(), [
        'prepareMainResume completed',
        'suggestSearch completed',
      ])
      const tasks = await db.selectFrom('jobApplierAssistantTasks').select('kind').execute()
      assert.deepEqual(
        [...new Set(tasks.map(({ kind }) => kind))].filter((k) => k !== 'text'),
        [],
      )
      for (const table of ['jobApplierSubmissions', 'jobApplierInbox', 'jobApplierJobs'] as const)
        assert.deepEqual(await db.selectFrom(table).selectAll().execute(), [], table)
      const browser = await db.selectFrom('jobApplierBackgroundBrowser').selectAll().execute()
      assert.deepEqual(
        browser.map(({ inUse, linkedin }) => [inUse, linkedin]),
        [[0, null]],
      )

      // Who skipped the ranking can still ask for it, and a later skip takes no ranking away.
      if (!persona.expected.weights)
        for (const input of [{ weights: evenly }, { skip: true }]) {
          const { status, body } = await post('/assistant/tools/call', {
            name: 'saveSearchPriorities',
            input,
          })
          const { result } = body as { result: z.infer<typeof SearchPriorities> }
          assert.deepEqual(
            [status, result.saved, result.skipped, result.weights],
            [200, true, false, evenly],
          )
        }

      await assert.rejects(requireEmpty(post), /already complete/)
    })

void test('a guide that changed adapts the run or stops it by name', async (t) => {
  const [persona] = personas
  const { home, post } = await newMac(t, persona, claudeApp.id)
  /** The same app with another line at the start of its guide. */
  const saying =
    (line: string): Post =>
    async (path, body) => {
      const answer = await post(path, body)
      const { result } = (answer.body ?? {}) as { result?: { guide?: string | null } }
      if (result?.guide) result.guide = `${line}\n${result.guide}`
      return answer
    }
  const stops = async (changed: Post, answers: Persona['answers'], reason: RegExp) => {
    await assert.rejects(
      setUpPerson({
        post: changed,
        persona: { ...persona, answers },
        assistant: claudeApp.id,
        home,
      }),
      (error) => error instanceof Deviation && reason.test(error.message),
    )
    await post('/assistant/setup', { releaseThread: true })
  }
  const { answers } = persona
  await stops(saying('Ask which days they can work.'), answers, /“assistant”.*which days/)
  await stops(saying('Then call setPause.'), answers, /with setPause/)
  await stops(post, { ...answers, resume: undefined }, /no scripted answer for “resume”/)
  // A line that asks for nothing is no obstacle. This person pastes the résumé, because the files
  // that the app lists are not known to be theirs, and those are never named.
  const { lines } = await setUpPerson({
    post: saying('Be brief.'),
    persona,
    assistant: claudeApp.id,
  })
  const told = lines.map(({ text }) => text).join('\n')
  assert.match(told, /"notShown":2/)
  assert.doesNotMatch(told, /applicant\.md/)
})

void test('real data is never set up by the simulation', () => {
  const real = '/Users/x/Library/Application Support/Job Applier/Data'
  const other = '/Users/x/Library/Application Support/Job Applier RC/Data'
  for (const [url, folder, why] of [
    ['http://127.0.0.1:7204/api', other, /real data/],
    ['http://localhost:7205', other, /real data/],
    ['http://127.0.0.1:7304/api', real, /real data/],
    ['http://127.0.0.1:7304/api', null, /No simulated/],
    ['https://example.org:7304', other, /on this Mac/],
  ] as const)
    assert.match(refusal(url, folder, real)!, why)
  assert.equal(refusal('http://127.0.0.1:7304/api', other, real), null)
})
