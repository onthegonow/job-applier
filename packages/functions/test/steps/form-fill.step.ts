import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { jobs } from '../lib/fixtures/areas/applications.js'
import {
  plannerForm,
  privacyAnswers,
  proposedAnswers,
  typedAnswers,
} from '../lib/fixtures/areas/forms.js'
import { noticedOnTheForm } from '../lib/fixtures/flows/answers.js'
import { eventually, file, page, put } from '../lib/fixtures/flows/calls.js'

const { id: jobId, company, title } = jobs.find((job) => job.company === 'Birchline')!
const expected = { ...proposedAnswers, ...typedAnswers, ...privacyAnswers }

type Page = ReturnType<typeof page>
const readJob = async ({ post }: Page) =>
  (await post('/editor/tracker', {})).jobs.find(({ id }) => id === jobId)!

export type FormRef = { formId: string }
export type FormField = {
  fieldId: string
  questionId: string
  questionVersion: string
  label: string
  suggestion?: { answer: string }
}
export type FormRequest = { requestId: string }

/** What each of the page's buttons does: a request on the job, until its result is saved. */
async function ask(app: Page, change: { request: 'capture' | 'fill'; [key: string]: unknown }) {
  const { version } = await readJob(app)
  const { requests } = await app.post('/editor/tracker/change', { jobId, version, ...change })
  return { requestId: requests.find(({ kind }) => kind === change.request)!.token }
}
const ended = (app: Page, requestId: string) =>
  eventually('the request to end', async () => {
    const now = await app.post('/editor/codex/status', { jobId, requestId })
    if (['queued', 'running'].includes(now.state)) return false
    assert.deepEqual([now.state, now.reason], ['done', null])
    return now
  })
const readForm = async ({ request }: Page, formId: string) => {
  const { status, body } = await request('GET', `/forms/jobs/${jobId}/${formId}`)
  assert.equal(status, 200)
  return (body as { fields: FormField[] }).fields
}

export const hasSavedAnswers = pikkuScenarioStep<void, { jobId: string }>({
  name: 'hasSavedAnswers',
  description: 'has the posting saved, and answers approved for an earlier application',
  default: async () => {
    // The posting is saved, so the app takes a form for it.
    const saved = 'app/outputs/opportunity-scout/jobs.json'
    const catalog = JSON.parse(file(saved)!) as object
    const posting = { id: jobId, company, title, versions: [] }
    put(saved, JSON.stringify({ ...catalog, [jobId]: posting }))
    return { jobId }
  },
})

export const asksToReadTheForm = pikkuScenarioStep<void, FormRequest>({
  name: 'asksToReadTheForm',
  description: 'asks for the application form to be read',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) =>
    ask(page(scenarioStep), { request: 'capture' }),
})

export const seesTheQuestions = pikkuScenarioStep<FormRequest, FormRef>({
  name: 'seesTheQuestions',
  description: 'sees the questions, with only the answers approved before as proposals',
  virtualUser: true,
  default: async (_services, { requestId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    await ended(app, requestId)
    const { status, body } = await app.request('GET', `/forms/jobs/${jobId}`)
    assert.equal(status, 200)
    const { forms } = body as { forms: { formId: string; formUrl: string }[] }
    assert.deepEqual(
      forms.map(({ formUrl }) => formUrl),
      [plannerForm.url],
    )
    const [{ formId }] = forms
    await eventually('the saved answers', async () => {
      const { run } = await app.post('/forms/fill/read', { jobId })
      assert.notEqual(run?.state, 'failed')
      return run?.state === 'done'
    })
    const fields = await readForm(app, formId)
    assert.deepEqual(
      fields.map(({ label }) => label),
      plannerForm.fields.map(({ label }) => label),
    )
    assert.deepEqual(
      Object.fromEntries(
        fields.flatMap(({ label, suggestion }) => (suggestion ? [[label, suggestion.answer]] : [])),
      ),
      proposedAnswers,
    )
    return { formId }
  },
})

/** The answers of the page that are approved for this job, by the question each belongs to. */
async function approvedAnswers({ request }: Page, formId: string) {
  const { body } = await request('GET', `/forms/questions?jobId=${jobId}`)
  type Row = { formId: string; question: string; answer?: Saved }
  type Saved = { answerId: string; scope: string; state: string; answer: unknown; origin?: string }
  return new Map(
    (body as { records: Row[] }).records.flatMap(({ formId: on, question, answer }) =>
      on === formId && answer?.scope === 'job' && answer.state === 'approved'
        ? [[question, answer] as const]
        : [],
    ),
  )
}

export const agreesToPrivacyTerms = pikkuScenarioStep<FormRef, FormRef>({
  name: 'agreesToPrivacyTerms',
  description: 'agrees to privacy terms in Settings, and only then has those questions answered',
  virtualUser: true,
  default: async (_services, { formId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const set = (agreeToPrivacyTerms?: boolean) =>
      app.post('/forms/preferences', { agreeToPrivacyTerms })
    assert.deepEqual(await set(), { agreeToPrivacyTerms: false, changedAt: null })
    const none = await approvedAnswers(app, formId)
    assert.equal(none.size, 0, 'nothing is answered before the person agrees')
    for (const agrees of [true, false, true]) {
      assert.equal((await set(agrees)).agreeToPrivacyTerms, agrees)
      const given = await approvedAnswers(app, formId)
      const answers = [...given].map(([question, { answer }]) => [question, answer])
      assert.deepEqual(Object.fromEntries(answers), agrees ? privacyAnswers : {})
      for (const { origin } of given.values()) assert.equal(origin, 'privacySetting')
    }
    return { formId }
  },
})

export type ApprovedForm = FormRef & { answerIds: string[] }

export const approvesTheAnswers = pikkuScenarioStep<FormRef, ApprovedForm>({
  name: 'approvesTheAnswers',
  description: 'approves the answers, and none can be entered before that',
  virtualUser: true,
  default: async (_services, { formId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const answerIds: string[] = []
    for (const field of await readForm(app, formId)) {
      const { label, questionId, questionVersion, suggestion } = field
      const answer = suggestion?.answer ?? typedAnswers[label]
      // A private question is left to the person, and the setting answered the ones about privacy.
      if (!answer || label in privacyAnswers) continue
      const about = {
        ...{ jobId, formId, questionId, scope: 'job' as const },
        expectedQuestionVersion: questionVersion,
      }
      const draft = await app.post('/forms/answers', { ...about, action: 'save', answer })
      const early = await app.request('POST', '/editor/tracker/change', {
        ...{ jobId, version: (await readJob(app)).version, request: 'fill', formId },
        answerIds: [draft.answerId],
      })
      assert.equal(early.status, 409, 'an answer that is not approved is never entered')
      const { answerId } = await app.post('/forms/answers', {
        ...{ ...about, action: 'approve', expectedAnswerId: draft.answerId },
      })
      answerIds.push(answerId)
    }
    return { formId, answerIds }
  },
})

export const asksToFillTheForm = pikkuScenarioStep<ApprovedForm, FormRequest>({
  name: 'asksToFillTheForm',
  description: 'asks for the approved answers to be entered',
  virtualUser: true,
  default: async (_services, { formId, answerIds }, { scenarioStep }) =>
    ask(page(scenarioStep), { request: 'fill', formId, answerIds }),
})

export const onlyApprovedAnswersWereEntered = pikkuScenarioStep<
  { notes: string[] },
  { entered: number }
>({
  name: 'onlyApprovedAnswersWereEntered',
  description: 'exactly the approved answers were entered',
  default: async (_services, { notes }) => {
    assert.deepEqual(
      notes.map((note) => JSON.parse(note)),
      [expected],
    )
    return { entered: Object.keys(expected).length }
  },
})

export const findsItReadyToSubmit = pikkuScenarioStep<
  ApprovedForm & FormRequest,
  { lastAction: string }
>({
  name: 'findsItReadyToSubmit',
  description: 'finds the form complete and not submitted, and is asked to submit it',
  virtualUser: true,
  default: async (_services, { formId, answerIds, requestId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const { progress } = await ended(app, requestId)
    const filled = (await readForm(app, formId)).filter(({ label }) => label in expected)
    assert.deepEqual(
      progress!.fields.map(({ state, attempts }) => [state, attempts]),
      filled.map(() => ['filled', 1]),
    )
    const job = await readJob(app)
    assert.deepEqual(job.requests, [])
    assert.equal(job.lastAction, 'Ready to submit – form complete')
    const [receipt] = job.verifiedPages!
    assert.equal(receipt.formId, formId)
    const approved = await approvedAnswers(app, formId)
    assert.deepEqual(
      receipt.fields.map(({ fieldId, answerId }) => [fieldId, answerId]),
      filled.map(({ fieldId, label }) => [fieldId, approved.get(label)!.answerId]),
    )
    // The ones the person chose, and those that their setting gave.
    assert.equal(receipt.fields.length, answerIds.length + Object.keys(privacyAnswers).length)
    assert.deepEqual([job.applied, job.status], ['', 'In review'], 'nothing was submitted')
    const { items } = await app.post('/editor/actions', {})
    const own = items.filter((item) => item.jobId === jobId).map(({ kind }) => kind)
    assert.ok(own.includes('submit'), `Submit is not in the list of what waits: ${own.join()}`)
    assert.ok(!own.includes('fillInterrupted') && !own.includes('browserBlocked'))
    // What the assistant noticed is there to read, without the one that repeats an answer.
    const { remarks } = await app.post('/editor/remarks', {})
    const noticed = remarks.filter(({ taskId }) => taskId === requestId)
    assert.deepEqual(
      noticed.map(({ text }) => text),
      [noticedOnTheForm],
    )
    return { lastAction: job.lastAction }
  },
})
