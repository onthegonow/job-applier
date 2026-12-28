// An application form: the assistant reads its questions, the app proposes an answer it knows, the
// person approves, and the assistant enters exactly that. It stops before Submit, as the app does.
import assert from 'node:assert/strict'
import { jobs } from '../lib/fixtures/areas/applications.js'
import {
  fillAsWorker,
  plannerForm,
  savedAnswer,
  seedSavedAnswer,
  taskData,
  typedAnswers,
} from '../lib/fixtures/areas/forms.js'
import type { Flow } from './runner.js'

const { id: jobId, company, title } = jobs.find((job) => job.company === 'Birchline')!
const expected = { [savedAnswer.label]: savedAnswer.answer, ...typedAnswers }

export const formFill: Flow = {
  name: 'form-fill',
  title: 'A person approves answers and has an application form filled',
  async prepare({ root, put, seed }) {
    // The posting is saved, so the app takes a form for it.
    const saved = { [jobId]: { id: jobId, company, title, versions: [] } }
    put('app/outputs/opportunity-scout/jobs.json', JSON.stringify(saved))
    await seed((db) => seedSavedAnswer(db, root))
  },
  async run({ api, assistant, step, until }) {
    const entered: Record<string, unknown> = {}
    assistant.on({
      name: 'read the form',
      kind: 'browser.read',
      when: /^Capture only\./m,
      answer: ({ prompt }) => {
        const { company, title } = taskData(prompt)
        return { ...plannerForm, company, title }
      },
    })
    assistant.on({
      name: 'fill the form',
      kind: 'browser.act',
      when: /Call approved_form_answers once/,
      answer: (task) => fillAsWorker(task.prompt, task.step, entered),
    })
    const readJob = async () => {
      const { jobs } = await api.post('/editor/tracker', {})
      return jobs.find(({ id }) => id === jobId)!
    }
    const readForm = async (formId: string) => {
      const { status, body } = await api.request('GET', `/forms/jobs/${jobId}/${formId}`)
      assert.equal(status, 200)
      return body as {
        formId: string
        fields: {
          fieldId: string
          questionId: string
          questionVersion: string
          label: string
          suggestion?: { answer: string }
        }[]
      }
    }
    /** What each of the page's buttons does: a request on the job, until its result is saved. */
    const request = async (change: { request: 'capture' | 'fill'; [key: string]: unknown }) => {
      const { version } = await readJob()
      const { requests } = await api.post('/editor/tracker/change', { jobId, version, ...change })
      const requestId = requests.find(({ kind }) => kind === change.request)!.token
      const status = await until(`the ${change.request} to end`, async () => {
        const now = await api.post('/editor/codex/status', { jobId, requestId })
        return !['queued', 'running'].includes(now.state) && now
      })
      assert.deepEqual([status.state, status.reason], ['done', null])
      return status
    }

    const page = await step('read the form', async () => {
      await request({ request: 'capture' })
      const { status, body } = await api.request('GET', `/forms/jobs/${jobId}`)
      assert.equal(status, 200)
      const { forms } = body as { forms: { formId: string; formUrl: string }[] }
      assert.deepEqual(
        forms.map(({ formUrl }) => formUrl),
        [plannerForm.url],
      )
      return readForm(forms[0].formId)
    })
    const { formId, fields } = page
    assert.deepEqual(
      fields.map(({ label }) => label),
      plannerForm.fields.map(({ label }) => label),
    )
    const proposed = fields.filter(({ suggestion }) => suggestion)
    assert.deepEqual(
      proposed.map(({ label, suggestion }) => [label, suggestion!.answer]),
      [[savedAnswer.label, savedAnswer.answer]],
      'only the answer that was approved before is proposed',
    )

    const answerIds = await step('approve the answers', async () => {
      const ids: string[] = []
      for (const { label, questionId, questionVersion, suggestion } of fields) {
        const answer = suggestion?.answer ?? typedAnswers[label]
        // A private question is left to the person.
        if (!answer) continue
        const about = {
          ...{ jobId, formId, questionId, scope: 'job' as const },
          expectedQuestionVersion: questionVersion,
        }
        const draft = await api.post('/forms/answers', { ...about, action: 'save', answer })
        const early = await api.request('POST', '/editor/tracker/change', {
          ...{ jobId, version: (await readJob()).version, request: 'fill', formId },
          answerIds: [draft.answerId],
        })
        assert.equal(early.status, 409, 'an answer that is not approved is never entered')
        const { answerId } = await api.post('/forms/answers', {
          ...{ ...about, action: 'approve', expectedAnswerId: draft.answerId },
        })
        ids.push(answerId)
      }
      return ids
    })
    assert.deepEqual(entered, {}, 'nothing is entered before the person asks for it')

    const { progress } = await step('fill the form', () =>
      request({ request: 'fill', formId, answerIds }),
    )
    assert.deepEqual(assistant.names(), ['read the form', 'fill the form'])
    assert.deepEqual(entered, expected, 'exactly the approved answers')
    const filled = fields.filter(({ label }) => label in expected)
    assert.deepEqual(
      progress!.fields.map(({ state, attempts }) => [state, attempts]),
      filled.map(() => ['filled', 1]),
    )

    await step('the application waits for the person', async () => {
      const job = await readJob()
      assert.deepEqual(job.requests, [])
      assert.equal(job.lastAction, 'Ready to submit – form complete')
      const [receipt] = job.verifiedPages!
      assert.equal(receipt.formId, formId)
      assert.deepEqual(
        receipt.fields.map(({ fieldId, answerId }) => [fieldId, answerId]),
        filled.map(({ fieldId }, i) => [fieldId, answerIds[i]]),
      )
      assert.deepEqual([job.applied, job.status], ['', 'In review'], 'nothing was submitted')
      const { items } = await api.post('/editor/actions', {})
      const own = items.filter((item) => item.jobId === jobId).map(({ kind }) => kind)
      assert.ok(own.includes('submit'), `Submit is not in the list of what waits: ${own.join()}`)
      assert.ok(!own.includes('fillInterrupted') && !own.includes('browserBlocked'))
    })
  },
}
