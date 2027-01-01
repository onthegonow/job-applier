import assert from 'node:assert/strict'
import { outdated } from '../../../../apps/app/src/lib/extraction.js'
import { pikkuScenarioStep } from '#pikku/scenarios'
import type { z } from 'zod'
import type { JobRequirements } from '../../src/job-applier/requirement.schemas.js'
import { flowingPage, replaceMain } from '../../src/job-applier/drafts.js'
import { resumeBase } from '../../src/job-applier/resume-base.js'
import {
  bakerFocus,
  bakerJob,
  bakerLetter,
  bakerLine,
  bakerOverview,
  bakerQuestion,
  bakerReading,
  bakerReason,
  bakerRequirements,
  bakerSentence,
  documentAsked,
} from '../lib/fixtures/areas/documents.js'
import { writtenText } from '../lib/fixtures/flows/folders.js'
import { eventually, dataFolder, page, plugin } from '../lib/fixtures/flows/calls.js'

export type JobRef = { jobId: string }
export type DocumentKind = 'resume' | 'letter'
type Page = ReturnType<typeof page>
const region = 'EU'

const readJob = async ({ post }: Page, jobId: string) =>
  (await post('/editor/tracker', {})).jobs.find(({ id }) => id === jobId)!
const requirementsOf = async ({ request }: Page, jobId: string) => {
  const { body } = await request('GET', '/job-applier/requirements/:jobId', { jobId })
  return body as z.infer<typeof JobRequirements>
}
const actionsOf = async ({ post }: Page, jobId: string) =>
  (await post('/editor/actions', {})).items.filter((item) => item.jobId === jobId)

export const hasMainResumes = pikkuScenarioStep<void, { regions: string[] }>({
  name: 'hasMainResumes',
  description: 'has a main résumé for the US and one for the EU, set up by hand',
  default: async () => {
    const regions = ['us', 'eu'] as const
    for (const each of regions) {
      const { template, fields } = resumeBase(bakerReading, each)
      const own = template.replace(flowingPage, '<main class="page">')
      // The letter needs no other file beside it.
      await replaceMain(each, { template: own, fields }, dataFolder())
    }
    return { regions: [...regions] }
  },
})

export type AddedJob = JobRef & { resumeId: string; pdf: string }
export const addsTheJob = pikkuScenarioStep<{ company: string }, AddedJob>({
  name: 'addsTheJob',
  description: 'adds the job it was told about and forks the résumé for it',
  template: 'adds the job at {company} and forks the résumé for it',
  virtualUser: true,
  default: async (_services, { company: at }, { scenarioStep }) => {
    // The app has no button for these: the person tells the assistant, which has these tools.
    const { tool } = plugin()
    const told = { ...bakerJob, company: at, coverLetter: true }
    const { jobId, created } = await tool<JobRef & { created: boolean }>('addJob', told)
    assert.equal(created, true)
    const app = page(scenarioStep)
    const { state } = await app.post('/editor/requirements/extraction', { jobId })
    const { status } = await requirementsOf(app, jobId)
    assert.deepEqual([state, status], ['none', 'not-analyzed'], 'the page offers to extract them')
    type Fork = { id: string; region: string; pdf: { path: string } }
    const { resume } = await tool<{ resume: Fork }>('forkResume', { jobId })
    assert.equal(resume.region, region)
    const { title, company, cover } = await readJob(app, jobId)
    assert.deepEqual([title, company, cover], [bakerJob.title, at, 'allowed'])
    return { jobId, resumeId: resume.id, pdf: resume.pdf.path }
  },
})

export const editsTheResume = pikkuScenarioStep<JobRef, { field: string }>({
  name: 'editsTheResume',
  description: 'changes a line of the résumé after it was checked',
  virtualUser: true,
  default: async (_services, { jobId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { fields, version } = await post('/editor/getResume', { region: 'eu', jobId })
    const [field, before] = Object.entries(fields)
      .reverse()
      .find(([, text]) => text.trim() && text !== bakerLine.before)!
    const changes = { [field]: [before, before + ' and more'] }
    const edit = { region: 'eu', jobId, changes, expectedVersion: version } as const
    assert.deepEqual((await post('/editor/saveResume', edit)).conflicts, [])
    return { field }
  },
})

export type DocumentRun = JobRef & { document: DocumentKind; runId: string }

/** What the Generate button does. */
export const asksForADocument = pikkuScenarioStep<JobRef & { document: DocumentKind }, DocumentRun>(
  {
    name: 'asksForADocument',
    description: 'asks for a document for the job',
    template: 'asks for the {document}',
    virtualUser: true,
    default: async (_services, { jobId, document }, { scenarioStep }) => {
      const { post } = page(scenarioStep)
      const key = { id: jobId, region } as const
      const { version, contextHash } =
        document === 'resume'
          ? await post('/editor/generation/resume', key)
          : await post('/editor/outline/read', key)
      const ask = { ...key, document, version, contextHash, replace: true }
      const { runId } = await post('/editor/generation/start', ask)
      return { jobId, document, runId }
    },
  },
)

export const isAskedToApprove = pikkuScenarioStep<DocumentRun, { eligible: boolean }>({
  name: 'isAskedToApprove',
  description: 'is asked to approve the document, and nothing is prepared before that',
  template: 'is asked to approve the {document}',
  virtualUser: true,
  default: async (_services, { jobId, document, runId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const proposal = await eventually('the proposal', async () => {
      const ask = { id: jobId, region, document, runId } as const
      const now = await app.post('/editor/generation/status', ask)
      assert.notEqual(now.status, 'failed', now.step)
      return now.status === 'ready' && now.proposal
    })
    assert.equal(proposal.eligible, true)
    // The notification and the main chat get it with the run to read and one question to ask.
    const waiting = (await actionsOf(app, jobId)).map((item) => ({
      ...{ kind: item.kind, notify: item.notify, run: item.runId, asks: item.ask.endsWith('?') },
    }))
    assert.deepEqual(waiting, [{ kind: document + 'Draft', notify: true, run: runId, asks: true }])
    const prepare = { jobId, source: 'tracker' }
    const early = await app.request('POST', '/job-applier/runs/application', prepare)
    assert.equal(early.status, 409, 'nothing is prepared before the answer')
    return { eligible: true }
  },
})

export const seesTheirWording = pikkuScenarioStep<
  DocumentRun & { prompts: string[] },
  { from: string }
>({
  name: 'seesTheirWording',
  description: 'sees that the edit is their own wording, and from which job',
  virtualUser: true,
  default: async (_services, { jobId, document, runId, prompts }, { scenarioStep }) => {
    const ask = { id: jobId, region, document, runId } as const
    const { proposal } = await page(scenarioStep).post('/editor/generation/status', ask)
    const [{ text, approvedFor }] = proposal!.changes
    const from = `${bakerJob.title}, ${bakerJob.company}`
    assert.deepEqual([text, approvedFor], [bakerLine.after, from])
    const given = prompts.map((prompt) => documentAsked(prompt).approvedLines)
    assert.deepEqual(given[0]?.[0].ranks, [1], 'it was for a requirement that asks for the same')
    assert.deepEqual(given[1], given[0], 'the reviewer sees what the writer saw')
    return { from }
  },
})

export const seesTheirSentence = pikkuScenarioStep<DocumentRun, { text: string }>({
  name: 'seesTheirSentence',
  description: 'sees which sentence of the letter they approved before, and for which job',
  virtualUser: true,
  default: async (_services, { jobId, document, runId }, { scenarioStep }) => {
    const { reused, focus, basedOn } = await eventually('the letter', async () => {
      const ask = { id: jobId, region, document, runId } as const
      const now = await page(scenarioStep).post('/editor/generation/status', ask)
      assert.notEqual(now.status, 'failed', now.step)
      return now.status === 'ready' && now.proposal
    })
    const from = `${bakerJob.title}, ${bakerJob.company}`
    assert.deepEqual(reused, [{ text: bakerSentence, from }])
    assert.deepEqual([focus, basedOn], [bakerFocus, from], 'it adapts the letter they sent')
    return { text: bakerSentence }
  },
})

export const correctsTheResponses = pikkuScenarioStep<JobRef & { from: string }, { rows: number }>({
  name: 'correctsTheResponses',
  description:
    'opens the approved lines for each requirement of the job, takes one away and brings it back',
  virtualUser: true,
  default: async (_services, { jobId, from }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const read = async (document: DocumentKind) => {
      const { comparison, rows } = await post('/editor/requirement-lines', { jobId, document })
      assert.equal(comparison, 'done')
      return rows
    }
    const [line, open] = await read('resume')
    assert.deepEqual([line.number, line.text, line.status], [1, bakerLine.after, 'similar'])
    assert.equal(line.similar, bakerRequirements.requirements[0].text)
    assert.deepEqual(line.judged, { relation: 'same', part: '', reason: bakerReason })
    assert.deepEqual(line.uses.at(-1)?.job.id, from)
    assert.deepEqual([open.number, open.text], [2, ''], 'one that only shares words has no line')
    const [sentence] = await read('letter')
    assert.deepEqual([sentence.text, sentence.uses[0].job.id], [bakerSentence, from])

    const { text, requirementId, requirement } = sentence
    const take = { text, requirementId, requirement }
    await post('/editor/requirement-lines/remove', { ...take, removed: true })
    const left = await read('letter')
    // It still shows the requirement of the other job, which it was approved for.
    assert.ok(left.every((row) => row.number === null || row.text !== text))
    assert.ok(left.some((row) => row.text === text))
    await post('/editor/requirement-lines/remove', { ...take, removed: false })
    assert.deepEqual((await read('letter'))[0], sentence)
    return { rows: left.length }
  },
})

export const answersTheQuestion = pikkuScenarioStep<DocumentRun, { answer: string }>({
  name: 'answersTheQuestion',
  description: 'reads what the edits do and answers the question that the résumé leaves open',
  virtualUser: true,
  default: async (_services, { jobId, document, runId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const read = () =>
      app.post('/editor/generation/status', { id: jobId, region, document, runId } as const)
    const { overview, questions, changes } = (await read()).proposal!
    assert.deepEqual(overview, bakerOverview)
    const { level, before, after } = changes[0].impact!
    assert.deepEqual([level, before, after], ['high', 'missing', 'covered'])
    const { id, question, example } = questions![0]
    assert.equal(question, bakerQuestion)
    const about = { jobId, runId, question: id } as const
    // The example is a guess, so its brackets have to go before it is an answer.
    await assert.rejects(
      app.post('/editor/generation/answer', { ...about, kind: 'fact', text: example! }),
    )
    await app.post('/editor/generation/answer', { ...about, kind: 'fact', text: 'In 2025.' })
    // They change their mind. The last answer is the one that counts.
    await app.post('/editor/generation/answer', { ...about, kind: 'no' })
    const { answers } = await read()
    assert.deepEqual(answers, [{ runId, question: id, asked: bakerQuestion, kind: 'no', text: '' }])
    return { answer: 'no' }
  },
})

export const approvesTheDocument = pikkuScenarioStep<DocumentRun, { state: string }>({
  name: 'approvesTheDocument',
  description: 'approves the document',
  template: 'approves the {document}',
  virtualUser: true,
  default: async (_services, { jobId, document, runId }, { scenarioStep }) => {
    const answer = { jobId, document, runId, approve: true }
    const { state } = await page(scenarioStep).post('/editor/generation/decide', answer)
    assert.equal(state, 'accepted')
    return { state }
  },
})

export const findsTheDocumentsSaved = pikkuScenarioStep<JobRef, { letter: string }>({
  name: 'findsTheDocumentsSaved',
  description:
    'finds the tailored résumé and the letter saved and in their previews, and the main résumé unchanged',
  virtualUser: true,
  default: async (_services, { jobId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const saved = await post('/editor/getResume', { region: 'eu', jobId })
    assert.ok(Object.values(saved.fields).includes(bakerLine.after), 'the tailored line is saved')
    const main = await post('/editor/getResume', { region: 'eu' })
    assert.ok(Object.values(main.fields).includes(bakerLine.before), 'the main one is as it was')
    const open = { id: jobId, action: 'open', region } as const
    // Nobody has to approve the letter: it is in the editor as soon as it is reviewed.
    const { text, version } = await eventually('the letter', async () => {
      const now = await post('/editor/editCoverLetter', open)
      return now.text && now
    })
    assert.equal(text, bakerLetter)
    const { fields } = saved
    const shown = [
      await post('/editor/previewResumePdf', { region: 'eu', jobId, fields }),
      await post('/editor/printCoverLetter', { id: jobId, action: 'preview', version }),
    ].map(({ base64 }) => Buffer.from(base64, 'base64').toString())
    assert.ok(shown[0].startsWith('%PDF-') && shown[0].includes(bakerLine.after), 'its preview')
    assert.equal(shown[1], '%PDF-' + bakerLetter)
    return { letter: text }
  },
})

export type PdfFiles = { resume: string; letter: string }
export const exportsThePdfs = pikkuScenarioStep<
  JobRef & { resumeId: string; pdf: string },
  PdfFiles
>({
  name: 'exportsThePdfs',
  description: 'exports the résumé and the letter as PDFs',
  virtualUser: true,
  default: async (_services, { jobId, resumeId, pdf }) => {
    type Pdf = { path: string; note: string | null }
    const { tool } = plugin()
    const { pdfs } = await tool<{ pdfs: Pdf[] }>('exportResumePdfs', { resume: resumeId })
    const letter = await tool<Pdf>('exportLetterPdf', { jobId })
    assert.deepEqual(
      [...pdfs, letter].map(({ note }) => note),
      [null, null],
    )
    return { resume: pdf, letter: letter.path }
  },
})

export const pdfsHoldTheDocuments = pikkuScenarioStep<PdfFiles, { checked: number }>({
  name: 'pdfsHoldTheDocuments',
  description: 'the PDFs hold what was approved',
  default: async (_services, files) => {
    const [resume, letter] = [files.resume, files.letter].map(writtenText)
    assert.ok(resume.startsWith('%PDF-') && resume.includes(bakerLine.after), 'the résumé')
    assert.equal(letter, '%PDF-' + bakerLetter)
    return { checked: 2 }
  },
})

export const selectsTheJob = pikkuScenarioStep<JobRef, { runId: string }>({
  name: 'selectsTheJob',
  description: 'ticks the job in the tracker, which prepares the application',
  virtualUser: true,
  default: async (_services, { jobId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const { version } = await readJob(app, jobId)
    await app.post('/editor/tracker/change', { jobId, version, patch: { selected: true } })
    const prepare = { jobId, source: 'tracker' } as const
    const { runId } = await app.post('/job-applier/runs/application', prepare)
    return { runId }
  },
})

type Run = {
  status: string
  waitingForReview: boolean
  review: { jobId: string; resumeSha256: string }
  output?: { outcome?: string }
}
const readRun = async ({ request }: Page, runId: string) => {
  const { status, body } = await request('GET', '/job-applier/runs/' + runId)
  assert.equal(status, 200)
  return body as Run
}

export const reviewsTheApplication = pikkuScenarioStep<JobRef & { runId: string }, { sha: string }>(
  {
    name: 'reviewsTheApplication',
    description: 'reads the prepared application and approves it',
    virtualUser: true,
    default: async (_services, { jobId, runId }, { scenarioStep }) => {
      const app = page(scenarioStep)
      const { review } = await eventually('the review', async () => {
        const now = await readRun(app, runId)
        assert.notEqual(now.status, 'failed')
        return now.waitingForReview && now
      })
      assert.equal(review.jobId, jobId)
      // The item opens the job's first step and names the run for the main chat.
      const waiting = (await actionsOf(app, jobId)).map(({ kind, route, focus }) => [
        kind,
        route,
        focus,
      ])
      assert.deepEqual(waiting, [['approval', '/app/resume', 'run:' + runId]])
      const shown = await app.request('GET', `/job-applier/runs/${runId}/resume`)
      assert.ok(String(shown.body).includes(bakerLine.after), 'the tailored résumé is in it')
      const { resumeSha256 } = review
      await app.post('/job-applier/runs/:runId/review', { runId, approve: true, resumeSha256 })
      return { sha: resumeSha256 }
    },
  },
)

export const seesTheApplicationReviewed = pikkuScenarioStep<
  JobRef & { runId: string },
  { outcome: string }
>({
  name: 'seesTheApplicationReviewed',
  description: 'sees the application reviewed and nothing more to do for the job',
  virtualUser: true,
  default: async (_services, { jobId, runId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const outcome = await eventually(
      'the approval',
      async () => (await readRun(app, runId)).output?.outcome,
    )
    assert.equal(outcome, 'reviewed')
    // A page that was open all the time finds out by itself, and then loads them.
    const view = await eventually('the requirements', async () => {
      const now = await app.post('/editor/requirements/extraction', { jobId })
      return now.state !== 'working' && now
    })
    assert.deepEqual([view.state, view.count], ['done', 2])
    const { status, sourceHash, requirements } = await requirementsOf(app, jobId)
    assert.equal(outdated(view, { status: 'not-analyzed', sourceHash }), true)
    assert.deepEqual([status, requirements.length], ['ready', 2])
    assert.deepEqual(await actionsOf(app, jobId), [])
    return { outcome }
  },
})

/** The page keeps the comments with the generated letter that they are about. */
const markup = (jobId: string, run: string) =>
  ({ jobId, region: 'eu', document: 'letter', run }) as const
const comment = 'Say which shop.'

export const commentsOnTheLetter = pikkuScenarioStep<JobRef, { version: string }>({
  name: 'commentsOnTheLetter',
  description: 'writes a comment on the letter',
  virtualUser: true,
  default: async (_services, { jobId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const open = { id: jobId, action: 'open', region } as const
    const { generated } = await post('/editor/editCoverLetter', open)
    const about = markup(jobId, generated!.run)
    const id = crypto.randomUUID()
    const snapshot = JSON.stringify({
      value: [{ type: 'p', field: 'letter', children: [{ text: bakerLetter }] }],
      fields: { letter: bakerLetter },
      pending: [],
      discussions: [{ id, quote: 'your shop', comments: [comment] }],
      decided: {},
    })
    const { version } = await post('/editor/annotations', about)
    const entry = { id: crypto.randomUUID(), kind: 'comment', thread: id, body: comment } as const
    const save = { version, snapshot, entries: [entry] }
    const saved = await post('/editor/annotations', { ...about, save })
    assert.equal(saved.conflict, false)
    return { version: saved.version }
  },
})

export const marksItSubmitted = pikkuScenarioStep<JobRef, { applied: string }>({
  name: 'marksItSubmitted',
  description: 'marks the job as applied for',
  virtualUser: true,
  default: async (_services, { jobId }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const { version } = await readJob(app, jobId)
    const change = { jobId, version, patch: { status: 'Applied' } }
    const { applied } = await app.post('/editor/tracker/change', change)
    assert.ok(applied)
    return { applied }
  },
})

export const readsWhatWasSubmitted = pikkuScenarioStep<JobRef, { refused: number }>({
  name: 'readsWhatWasSubmitted',
  description:
    'reads the letter, its requirements and comments as submitted, sees where its sentence was approved, and cannot edit them',
  virtualUser: true,
  default: async (_services, { jobId }, { scenarioStep }) => {
    const { post, request } = page(scenarioStep)
    const { snapshot, frozen, review } = await post('/editor/submission', { jobId })
    assert.deepEqual([snapshot?.letter, frozen], [bakerLetter, true])
    assert.ok(review.requirements?.requirements.length, 'the requirements')
    assert.ok(review.letterFrom?.requirements.length, 'what the letter was made from')
    const { open, history } = review.comments.letter
    assert.deepEqual([open[0].replies[0].text, history[0].state], [comment, 'accepted'])
    const { history: lines } = review.comments.resume
    assert.deepEqual([lines[0].after, lines[0].state], [bakerLine.after, 'accepted'])

    const uses = await eventually('the sentence they sent', async () => {
      const ask = { jobId, document: 'letter' } as const
      const { rows } = await post('/editor/requirement-lines', ask)
      const sent = rows.find((row) => row.text === bakerSentence)?.uses
      return sent?.[0].approvals.some(({ how }) => how === 'submitted') && sent
    })
    assert.deepEqual([uses.length, uses[0].job.id], [1, jobId], 'one application is one use')

    const about = markup(jobId, 'letter')
    const { version } = await post('/editor/annotations', about)
    const letter = { id: jobId, region, document: 'letter', version: 'x', contextHash: 'x' }
    const writes = {
      '/editor/annotations': { ...about, save: { version, snapshot: '{}' } },
      '/editor/saveResume': { region: 'eu', jobId, changes: {} },
      '/editor/editCoverLetter': { id: jobId, region, action: 'save', version: 'x', text: 'x' },
      '/editor/generation/start': { ...letter, replace: true },
      '/editor/generation/decide': { jobId, document: 'resume', runId: 'x', approve: false },
      '/editor/generation/answer': { jobId, runId: 'x', question: 'q1', kind: 'no' },
      '/job-applier/runs/application': { jobId, source: 'tracker' },
    }
    for (const [route, input] of Object.entries(writes))
      assert.equal((await request('POST', route, input)).status, 409, route)
    return { refused: Object.keys(writes).length }
  },
})
