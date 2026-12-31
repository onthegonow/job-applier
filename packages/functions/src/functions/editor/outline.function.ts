import {
  BadRequestError,
  ConflictError,
  ServiceUnavailableError,
  NotFoundError,
} from '#pikku/error'
import { editApplication, assertOpen } from '../../job-applier/submission.js'
import { pikkuSessionlessFunc } from '#pikku/function'

import {
  OutlineKey,
  OutlineSave,
  OutlineView,
  StartGeneration,
  ResumePlan,
  GenerationStatus,
  GenerationRun,
  Proposal,
  DecideProposal,
  DecidedProposal,
  AnswerQuestion,
  SavedAnswers,
  DocumentContext,
} from '../../job-applier/outline.schemas.js'

import { WorkflowRunOutput } from '../../schemas/workflow/workflow.schemas.js'
import { recordLetterAnswer } from '../../submissions/comments.js'
import { saveOutline, runPath, lockedPlan } from '../../job-applier/outline.js'
import { permitsLetter } from '../../job-applier/tracker.js'

import {
  jobApplierPaths,
  lockedApplication,
  readJson,
  writeJson,
} from '../../job-applier/storage.js'
import { join } from 'node:path'
import { requireText } from '../../providers/settings.js'
import { ErrorCode } from '../../providers/contract.js'
import { assistantById } from '../../providers/detect.js'
import { taskQueue } from '../../providers/task-queue.js'

import { context, resumeContext } from '../../job-applier/document-context.js'
import { clearAnswer, saveAnswer, savedAnswers } from '../../job-applier/document-evidence.js'
import { readDraft } from '../../job-applier/letters.js'
import {
  declineLetter,
  documentProposal,
  documentProposals,
  nextForProposal,
  rewritten,
  writtenFrom,
} from '../../job-applier/document-proposals.js'
import { hasPrompts, resume } from '../../job-applier/drafts.js'
import { startFromBranch } from '../../job-applier/resume-tree.js'
import { acceptedText } from '../../learning/learning-store.js'
import { readExtraction } from '../../requirements/extraction-run.js'
import { generationSentence, stepTitle } from '../../lib/step-name.js'
export const readResumePlan = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this after forkResume and before startDocumentGeneration with `document: resume`, which takes the `version` and `contextHash` it returns. It names the job’s active résumé revision, written from the job’s own fork as it is now, with every edit in it, or else from the main for this region. `runId` is the last generation: getDocumentGeneration shows its proposal, and decideDocumentProposal takes the person’s answer.',
  auth: false,
  readonly: true,
  input: OutlineKey,
  output: ResumePlan,
  func: async ({ catalogSheets, kysely, content }, data) => {
    return (await resumeContext({ catalogSheets, kysely, content }, data)).view
  },
})
export const readLetterOutline = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this before startDocumentGeneration with `document: letter`, which takes the `version` and `contextHash` it returns. It loads the letter’s outline, job-specific instructions and current evidence, once the application form’s cover letter field was captured or addJob was given `coverLetter`. Do the résumé first, up to the person’s answer, because the letter is written from it. `runId` is the last generation, as in readResumePlan.',
  auth: false,
  readonly: true,
  input: OutlineKey,
  output: OutlineView,
  func: async ({ catalogSheets, kysely, content }, data) =>
    (await context({ catalogSheets, kysely, content }, data)).view,
})
export const changeLetterOutline = pikkuSessionlessFunc({
  description: 'Save a reusable or job-specific outline without changing any letter.',
  auth: false,
  input: OutlineSave,
  output: OutlineView,
  func: async ({ catalogSheets, kysely, content }, data) => {
    if (!(await permitsLetter(catalogSheets, data.id)))
      throw new ConflictError('Capture the cover letter field first.')
    await editApplication(kysely, data.id, () => saveOutline(data))
    return (await context({ catalogSheets, kysely, content }, data)).view
  },
})
export const startDocumentGeneration = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this after readResumePlan or readLetterOutline: write a résumé or letter proposal, with `version` and `contextHash` from a fresh readResumePlan (résumé) or readLetterOutline (letter). The order for each document is: generate it here, show the person the proposal from getDocumentGeneration, call decideDocumentProposal with their answer, then export it with exportResumePdfs or exportLetterPdf. Finish the résumé before the letter, which is written from it. startApplicationReview comes last. A repeated call returns the active run.',
  tags: ['outbound'],
  auth: false,
  input: StartGeneration,
  output: WorkflowRunOutput,
  func: async ({ catalogSheets, kysely, content, workflowService }, data, { rpc }) => {
    await assertOpen(kysely, data.id)
    requireText()
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const services = { catalogSheets, kysely, content }
    const resume = data.document === 'resume' ? await resumeContext(services, data) : null
    const snapshot = resume?.snapshot ?? lockedPlan(await context(services, data), data)
    const previousDocument = resume ? null : readDraft(data.id, jobApplierPaths())
    if (
      snapshot.version !== data.version ||
      snapshot.contextHash !== data.contextHash ||
      (previousDocument && previousDocument.version !== data.version)
    )
      throw new ConflictError('Refresh the document and its priorities before generating.')
    // Without any, the run first has them read. A posting that was read and has none stays without.
    if (
      !snapshot.requirements.length &&
      (await readExtraction({ ...services, workflowService }, data.id)).state === 'done'
    )
      throw new ConflictError('No requirements were found in the job description.')
    if (
      !data.replace &&
      (previousDocument?.current?.edited || previousDocument?.current?.text.trim())
    )
      throw new ConflictError('Confirm before replacing a draft.')
    return lockedApplication(
      join(jobApplierPaths().local, 'document-starts', data.id),
      async () => {
        const file = runPath(data)
        const previous = readJson<string | null>(file, null)
        const status = previous ? await workflowService.getRunStatus(previous) : null
        if (
          previous &&
          status &&
          !status.completedAt &&
          !['failed', 'cancelled', 'completed', 'succeeded'].includes(status.status)
        )
          return { runId: previous }
        // A first résumé starts from the branch for the job's role and industry, when there is one.
        const side = data.region === 'EU' ? 'eu' : 'us'
        const branched = !!resume && (await startFromBranch({ kysely, content }, data.id, side))
        const facts = branched ? (await resumeContext(services, data)).snapshot : snapshot
        const run = await rpc.startWorkflow('generateReviewedDocument', facts)
        writeJson(file, run.runId)
        return run
      },
    )
  },
})
export const getDocumentGeneration = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Show how far a generation is, and its proposal once it is ready. For a résumé, show the person the `overview`, then each of the `questions`, then the `changes` in their order, each with its `original`, `text` and `reason`. `impact` says how much a change helps and what it does for its main requirement. Null means polish: say so, and claim no more for it. The `example` of a question is a guess at an answer: show it as one, for them to correct. Save what they answer to a question with answerResumeQuestion. `answers` has what they said before. Leave out the changes whose `field` is in `outdated`: the person rewrote those lines since, so accepting skips them. An older proposal can have no overview, questions or impact, and a `placeholder` that asks for a detail. For a letter, show them `text`. `focus` says which requirements it is built around and why, and `basedOn` which job’s letter it adapts. Then call decideDocumentProposal with their answer. A letter is `waiting` until they answered, and has `appliedVersion` once it is the saved one. One that is not `eligible` cannot be accepted: `validation.concerns` says why.',
  auth: false,
  readonly: true,
  input: GenerationRun,
  output: GenerationStatus,
  func: async ({ kysely, workflowService }, data) => {
    const { id, runId } = data
    if (!workflowService || readJson(runPath(data), null) !== runId)
      throw new NotFoundError('Unknown document run.')
    const status = await workflowService.getRunStatus(runId)
    if (!status) throw new NotFoundError('No workflow status.')
    const result = Proposal.safeParse(status.output)
    const task = await taskQueue(kysely).ofRun(runId)
    const step =
      status.steps.find((s) => s.status === 'running')?.name ?? status.steps.at(-1)?.name ?? ''
    const state = result.success
      ? ('ready' as const)
      : status.completedAt || ['failed', 'cancelled'].includes(status.status)
        ? ('failed' as const)
        : ('running' as const)
    const failed = !result.success && task?.state === 'failed'
    const proposal = result.success && result.data.id === id ? result.data : undefined
    const letter = proposal?.document === 'letter' && proposal
    const saved = letter && readDraft(id, jobApplierPaths())
    return {
      status: state,
      step:
        state === 'ready'
          ? 'The proposal is ready.'
          : state === 'running'
            ? generationSentence(step)
            : stepTitle(step),
      assistant: assistantById(task?.provider ?? null)?.name,
      problem: failed ? ErrorCode.safeParse(task.errorCode).data : undefined,
      resumeAt: failed ? (task.resumeMs ?? undefined) : undefined,
      proposal:
        saved && saved.current?.text === letter.text
          ? { ...letter, appliedVersion: saved.version }
          : proposal,
      ...(letter && {
        waiting: (await documentProposal({ kysely, workflowService }, data))?.state === 'waiting',
      }),
      ...(proposal?.document === 'resume' && {
        answers: (await savedAnswers(kysely, id)).answers,
        outdated: await rewritten(proposal),
      }),
    }
  },
})

export const answerResumeQuestion = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save what the person answered to one of the `questions` of a résumé proposal, as getDocumentGeneration gives them. Call it only with what they said in this conversation, never with a guess, an `example` they have not confirmed or your own wording of a fact. A fact becomes evidence for the next generation, and changes nothing in the résumé now. After a no, this job never claims it or asks again. Then offer to generate again: call readResumePlan and startDocumentGeneration once they have answered all they want to.',
  auth: false,
  input: AnswerQuestion,
  output: SavedAnswers,
  func: async ({ kysely, workflowService, workflowRunService }, input) => {
    const { jobId, runId, question: asked, kind, text } = input
    if (kind === 'fact' && !text) throw new BadRequestError('Give their answer in `text`.')
    if (kind === 'fact' && /\[[^\]]+\]/.test(text!))
      throw new BadRequestError('Replace each part in [brackets] with what is true, or remove it.')
    await editApplication(kysely, jobId, async () => {
      if (kind === 'clear') return clearAnswer(kysely, jobId, runId, asked)
      const all = await documentProposals({ kysely, workflowService }, jobId, 'resume')
      const found = all.find((each) => each.runId === runId)
      const question =
        found && 'proposal' in found && found.proposal.questions?.find(({ id }) => id === asked)
      if (!question)
        throw new NotFoundError(
          'The job’s last résumé suggestions do not ask this. getDocumentGeneration has its `questions`.',
        )
      const given = DocumentContext.parse((await workflowService?.getRun(runId))?.input)
      const data = await writtenFrom(workflowRunService, runId, given)
      await saveAnswer(kysely, data, runId, question, kind === 'no' ? null : text!)
    })
    return { answers: (await savedAnswers(kysely, jobId)).answers }
  },
})

export const decideDocumentProposal = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Record the person’s answer to a résumé or cover letter proposal, all of it at once, as the editor does. Call it only after they have seen the whole proposal from getDocumentGeneration and said yes or no in this conversation. Never decide it for them. After a yes, the résumé suggestions or the letter are in the job’s own copy: go on with exportResumePdfs or exportLetterPdf. After a no, the saved text stays, and you can generate again with what they want changed. If they want only some résumé changes, point them to the Résumé page. A repeated call changes nothing and says so.',
  auth: false,
  input: DecideProposal,
  output: DecidedProposal,
  func: async ({ kysely, workflowService, workflowRunService }, input, { rpc }) => {
    const { jobId, document, runId, approve, omitPlaceholders } = input
    await assertOpen(kysely, jobId)
    const find = async () => {
      const all = await documentProposals({ kysely, workflowService }, jobId, document)
      return all.find((each) => each.runId === runId)
    }
    const already = {
      state: 'already' as const,
      changes: [],
      note:
        document === 'letter' && !approve
          ? 'This proposal is not waiting, so nothing changed. If its text is the saved letter, generate a new one with `replace` or let the person edit it on the Letters page.'
          : 'This proposal was answered before, or its text is in use already, or its lines were rewritten since. Nothing changed.',
    }
    const found = await find()
    if (!found)
      throw new NotFoundError(
        'This is not the job’s last generation. readResumePlan and readLetterOutline give its `runId`.',
      )
    if (found.state === 'settled') return already
    if (found.state !== 'waiting') {
      if (!approve && found.state !== 'generating') return already
      throw new ConflictError(nextForProposal(found)!)
    }
    const { proposal, data, open, region } = found

    if (document === 'letter') {
      const about = { jobId, region, runId }
      const before = readDraft(jobId, jobApplierPaths()).current?.text ?? ''
      const texts = { before, after: proposal.text }
      if (!approve) {
        await declineLetter(kysely, jobId, runId)
        await recordLetterAnswer(kysely, about, false, texts)
        return {
          state: 'declined' as const,
          changes: [],
          note: 'The letter was not saved. Ask what they want changed before you generate another.',
        }
      }
      const { appliedVersion } = await rpc.invoke('adoptReviewedDocument', {
        data: {
          ...(await writtenFrom(workflowRunService, runId, data)),
          text: proposal.text,
          changes: [],
        },
        result: proposal,
      })
      if (!appliedVersion)
        throw new ConflictError('The letter was changed meanwhile, so it was left as it is.')
      await recordLetterAnswer(kysely, about, true, texts)
      await rpc.invoke('keepLinesSoon', { jobId })
      return {
        state: 'accepted' as const,
        changes: [],
        note: 'The letter is saved. Call exportLetterPdf for its PDF.',
      }
    }

    const side = region === 'EU' ? ('eu' as const) : ('us' as const)
    const { fields, version } = await resume(side, undefined, undefined, jobId)
    const changes = open.map((change) => {
      const before = fields[change.field]
      const placeholder = omitPlaceholders ? null : (change.placeholder ?? null)
      const after = approve ? acceptedText({ proposedText: change.text, placeholder }) : before
      return { field: change.field, before, after }
    })
    try {
      // What the editor's own buttons call, so the text, its history and the record are the same.
      const saved = await rpc.invoke('saveResume', {
        region: side,
        jobId,
        expectedVersion: version,
        changes: Object.fromEntries(
          changes.map(({ field, before, after }) => [field, [before, after]]),
        ),
        decisions: open.map(({ field }) => ({
          field,
          run: runId,
          reopen: false,
          action: approve ? ('accept' as const) : ('reject' as const),
          batch: open.length,
        })),
      })
      if (!approve)
        return {
          state: 'declined' as const,
          changes: [],
          note: 'The résumé keeps its text. Ask what they want changed before you generate again.',
        }
      return {
        state: 'accepted' as const,
        changes: changes
          .filter(({ before, after }) => before !== after)
          .map(({ before, after }) => ({ before, after })),
        note: hasPrompts(saved.fields)
          ? 'The changes are saved. The text has open [[placeholders]], so it cannot be sent yet: the person fills them in on the Résumé page.'
          : 'The changes are saved. Call exportResumePdfs for the PDF.',
      }
    } catch (error) {
      // Of two calls at one moment, the second finds the text changed by the first.
      if ((await find())?.state === 'settled') return already
      throw error
    }
  },
})
