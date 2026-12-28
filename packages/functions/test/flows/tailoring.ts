// One application, from a job somebody tells about to its review: the résumé is forked and tailored,
// a cover letter is written, both are exported as PDFs, and the prepared application waits.
import assert from 'node:assert/strict'
import { replaceMain } from '../../src/job-applier/drafts.js'
import { resumeBase } from '../../src/job-applier/resume-base.js'
import {
  bakerJob,
  bakerLetter,
  bakerLine,
  bakerReading,
  documentAsked,
  judgedMissing,
  plainRenderer,
} from '../lib/fixtures/areas/documents.js'
import { writtenText } from '../lib/fixtures/flow-app.js'
import type { Task } from './assistant.js'
import type { Flow } from './runner.js'

type Document = 'resume' | 'letter'
const region = 'EU'

const changed = ({ prompt }: Task) => ({
  changes: documentAsked(prompt)
    .editable.filter(({ text }) => text === bakerLine.before)
    .map(({ field }) => ({
      ...{ field, text: bakerLine.after, reason: 'Shows the lead.', requirementIds: [] },
    })),
})
const letter = () => ({ text: bakerLetter })

export const tailoring: Flow = {
  name: 'tailoring',
  title: 'A person gets a job’s résumé, cover letter, PDFs and prepared application',
  async prepare({ root, env, programs, put }) {
    for (const each of ['us', 'eu'] as const)
      await replaceMain(each, resumeBase(bakerReading, each), root)
    env.JOB_APPLIER_RENDER_BUN = process.execPath
    programs.push(process.execPath)
    put('app/' + plainRenderer.path, plainRenderer.code)
  },
  async run({ api, assistant, step, until }) {
    // The reviewer is told that it is one. Each document has a prompt of its own.
    for (const [document, starts, answer] of [
      ['résumé', 'Tailor the supplied résumé', changed],
      ['letter', 'Write a plain-text cover letter', letter],
    ] as const) {
      const isReview = 'You are the sole independent adversarial reviewer'
      assistant.on({
        name: 'review the ' + document,
        kind: 'text',
        when: new RegExp(`${starts}[^]*${isReview}`),
        answer: (task) => ({ ...answer(task), ...judgedMissing(task.prompt) }),
      })
      assistant.on({
        name: 'write the ' + document,
        kind: 'text',
        when: new RegExp(starts),
        answer,
      })
    }

    // The app has no button for these: the person tells the assistant, which has these tools.
    const { jobId, resume } = await step('add the job and fork the résumé', async () => {
      const told = { ...bakerJob, coverLetter: true }
      const { jobId, created } = await api.tool<{ jobId: string; created: boolean }>('addJob', told)
      assert.equal(created, true)
      type Fork = { id: string; region: string; exportFolder: string; pdf: { path: string } }
      const { resume } = await api.tool<{ resume: Fork }>('forkResume', { jobId })
      assert.equal(resume.region, region)
      return { jobId, resume }
    })
    const key = { id: jobId, region } as const
    const job = async () => {
      const { jobs } = await api.post('/editor/tracker', {})
      return jobs.find(({ id }) => id === jobId)!
    }
    const actions = async () =>
      (await api.post('/editor/actions', {})).items.filter((item) => item.jobId === jobId)
    const { title, company, cover } = await job()
    assert.deepEqual([title, company, cover], [bakerJob.title, bakerJob.company, 'allowed'])

    /** What the Generate button does, up to the person's yes. */
    const write = async (document: Document) => {
      const { version, contextHash } =
        document === 'resume'
          ? await api.post('/editor/generation/resume', key)
          : await api.post('/editor/outline/read', key)
      const ask = { ...key, document, version, contextHash, replace: true }
      const { runId } = await api.post('/editor/generation/start', ask)
      const progress = () => api.post('/editor/generation/status', { ...key, document, runId })
      const proposal = await until('the proposal', async () => {
        const now = await progress()
        assert.notEqual(now.status, 'failed', now.step)
        return now.status === 'ready' && now.proposal
      })
      assert.equal(proposal.eligible, true)
      assert.deepEqual(
        (await actions()).map(({ kind }) => kind),
        [document + 'Draft'],
        'it waits for the person',
      )
      const early = await api.request('POST', '/job-applier/runs/application', {
        ...{ jobId, source: 'tracker' },
      })
      assert.equal(early.status, 409, 'nothing is prepared before the answer')
      const decided = await api.post('/editor/generation/decide', {
        ...{ jobId, document, runId, approve: true },
      })
      assert.equal(decided.state, 'accepted')
      return { proposal, decided }
    }

    await step('tailor the résumé', async () => {
      const { decided } = await write('resume')
      assert.deepEqual(decided.changes, [bakerLine])
      const saved = await api.post('/editor/getResume', { region: 'eu', jobId })
      assert.ok(Object.values(saved.fields).includes(bakerLine.after))
      const main = await api.post('/editor/getResume', { region: 'eu' })
      assert.ok(Object.values(main.fields).includes(bakerLine.before), 'the main one is as it was')
    })
    await step('write the cover letter', async () => {
      await write('letter')
      const saved = await api.post('/editor/editCoverLetter', { id: jobId, action: 'open', region })
      assert.equal(saved.text, bakerLetter)
    })
    assert.deepEqual(assistant.names(), [
      ...['write the résumé', 'review the résumé'],
      ...['write the letter', 'review the letter'],
    ])

    await step('export the PDFs', async () => {
      type Pdf = { path: string; note: string | null }
      const { pdfs } = await api.tool<{ pdfs: Pdf[] }>('exportResumePdfs', { resume: resume.id })
      assert.deepEqual(
        pdfs.map(({ note }) => note),
        [null],
      )
      const pdf = await api.tool<Pdf>('exportLetterPdf', { jobId })
      assert.equal(pdf.note, null)
      const [first, second] = [resume.pdf.path, pdf.path].map(writtenText)
      assert.ok(first.startsWith('%PDF-') && first.includes(bakerLine.after), 'the résumé')
      assert.equal(second, '%PDF-' + bakerLetter)
    })

    await step('prepare the application', async () => {
      // As the tracker's tick does. The page prepares only a job that has it.
      const { version } = await job()
      const patch = { selected: true }
      await api.post('/editor/tracker/change', { jobId, version, patch })
      const { runId } = await api.post('/job-applier/runs/application', {
        ...{ jobId, source: 'tracker' },
      })
      const readRun = async () => {
        const { status, body } = await api.request('GET', '/job-applier/runs/' + runId)
        assert.equal(status, 200)
        return body as {
          status: string
          waitingForReview: boolean
          review: { jobId: string; resumeSha256: string }
          output?: { outcome?: string }
        }
      }
      const { review } = await until('the review', async () => {
        const now = await readRun()
        assert.notEqual(now.status, 'failed')
        return now.waitingForReview && now
      })
      assert.equal(review.jobId, jobId)
      const [ready, ...others] = await actions()
      assert.deepEqual([ready.kind, ready.focus, others], ['approval', 'run:' + runId, []])
      const shown = await api.request('GET', `/job-applier/runs/${runId}/resume`)
      assert.ok(String(shown.body).includes(bakerLine.after), 'the tailored résumé is in it')

      const { resumeSha256 } = review
      await api.post('/job-applier/runs/:runId/review', { runId, approve: true, resumeSha256 })
      await until('the approval', async () => (await readRun()).output?.outcome === 'reviewed')
      assert.deepEqual(await actions(), [])
    })
  },
}
