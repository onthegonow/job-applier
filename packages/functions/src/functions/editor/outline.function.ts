import { generatedLetter } from '../../job-applier/generated-letter.js'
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
  documentProposal,
  documentProposals,
  newestGeneration,
  nextForProposal,
  rewritten,
  writtenFrom,
} from '../../job-applier/document-proposals.js'
import { hasPrompts, resume } from '../../job-applier/drafts.js'
import { startFromBranch } from '../../job-applier/resume-tree.js'
import { acceptedText } from '../../learning/learning-store.js'
import { readExtraction } from '../../requirements/extraction-run.js'
import { goesOnByItself } from '../../lib/lost-runs.js'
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
    'Call this after readResumePlan or readLetterOutline: write a résumé proposal or a cover letter, with `version` and `contextHash` from a fresh readResumePlan (résumé) or readLetterOutline (letter). For a résumé: generate it here, show the person the proposal from getDocumentGeneration, call decideDocumentProposal with their answer, then exportResumePdfs. Finish it before the letter, which is written from it. A finished letter goes into the editor by itself: it becomes the text of an empty letter, or suggestions on the text that is there, which stays. Show it to the person with getDocumentGeneration, then exportLetterPdf. `replace` is their yes to drop suggestions of an earlier letter that they have not decided on. startApplicationReview comes last. A repeated call returns the active run.',
  tags: ['outbound'],
  auth: false,
  input: StartGeneration,
  output: WorkflowRunOutput,
  func: async ({ catalogSheets, kysely, content, workflowService, logger }, data, { rpc }) => {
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
    if (!data.replace && !resume && (await generatedLetter(kysely, data.id))?.open)
      throw new ConflictError(
        'Suggestions from the last cover letter are not decided on yet. Confirm with `replace` before they are replaced.',
      )
    return lockedApplication(
      join(jobApplierPaths().local, 'document-starts', data.id),
      async () => {
        const previous = readJson<string | null>(runPath(data), null)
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
        showRun(data, run.runId)
        // The writing goes on meanwhile, and a check that cannot start is no reason to stop it.
        await rpc
          .invoke('checkBeforeWork', { jobId: data.id })
          .catch((error: unknown) => logger.warn(`The posting was not checked: ${String(error)}`))
        return run
      },
    )
  },
})
/** The run whose progress and proposal the pages of this document show. */
export const showRun = (key: Parameters<typeof runPath>[0], runId: string) =>
  writeJson(runPath(key), runId)

export const getDocumentGeneration = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Show how far a generation is, and its proposal once it is ready. For a résumé, show the person the `overview`, then each of the `questions`, then the `changes` in their order, each with its `original`, `text` and `reason`. `impact` says how much a change helps and what it does for its main requirement. Null means polish: say so, and claim no more for it. One with `forPage` is a shorter line that the page limit needs: say that the others fit only with it. The `example` of a question is a guess at an answer: show it as one, for them to correct. Save what they answer to a question with answerResumeQuestion. `answers` has what they said before. Leave out the changes whose `field` is in `outdated`: the person rewrote those lines since, so accepting skips them. An older proposal can have no overview, questions or impact, and a `placeholder` that asks for a detail. Then call decideDocumentProposal with their answer. For a letter, show them `text`. It needs no answer: it is in the editor, where they can change it. `focus` says which requirements it is built around and why, and `basedOn` which job’s letter it adapts. It has `appliedVersion` when it is the saved letter, and is `waiting` while its suggestions on an earlier text are undecided: the person accepts or rejects those on the Cover letter page. A document that is not `eligible` is not used: `validation.concerns` says why.',
  auth: false,
  readonly: true,
  input: GenerationRun,
  output: GenerationStatus,
  func: async ({ kysely, workflowService }, data) => {
    const { id } = data
    if (!workflowService) throw new NotFoundError('Unknown document run.')
    const runId = await newestGeneration({ kysely, workflowService }, data.runId)
    if (![runId, data.runId].includes(readJson(runPath(data), '')))
      throw new NotFoundError('Unknown document run.')
    const status = await workflowService.getRunStatus(runId)
    if (!status) throw new NotFoundError('No workflow status.')
    const run = await workflowService.getRun(runId)
    const result = Proposal.safeParse(status.output)
    const task = await taskQueue(kysely).ofRun(runId)
    const step =
      status.steps.find((s) => s.status === 'running')?.name ?? status.steps.at(-1)?.name ?? ''
    const state = result.success
      ? ('ready' as const)
      : (status.completedAt || ['failed', 'cancelled'].includes(status.status)) &&
          !(run && (await goesOnByItself(kysely, run)))
        ? ('failed' as const)
        : ('running' as const)
    const failed = !result.success && task?.state === 'failed'
    const proposal = result.success && result.data.id === id ? result.data : undefined
    const letter = proposal?.document === 'letter' && proposal
    const saved = letter && readDraft(id, jobApplierPaths())
    return {
      runId,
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
    'Record the person’s answer to a résumé proposal, all of it at once, as the editor does. It is only for résumés: a cover letter goes into the editor by itself. Call it only after they have seen the whole proposal from getDocumentGeneration and said yes or no in this conversation. Never decide it for them. After a yes, the suggestions are in the job’s own copy: go on with exportResumePdfs. After a no, the saved text stays, and you can generate again with what they want changed. If they want only some résumé changes, point them to the Résumé page. A repeated call changes nothing and says so.',
  auth: false,
  input: DecideProposal,
  output: DecidedProposal,
  func: async ({ kysely, workflowService }, input, { rpc }) => {
    const { jobId, runId, approve, omitPlaceholders } = input
    await assertOpen(kysely, jobId)
    const find = async () => {
      const all = await documentProposals({ kysely, workflowService }, jobId, 'resume')
      return all.find((each) => each.runId === runId)
    }
    const already = {
      state: 'already' as const,
      changes: [],
      note: 'This proposal was answered before, or its text is in use already, or its lines were rewritten since. Nothing changed.',
    }
    const found = await find()
    if (!found)
      throw new NotFoundError(
        'This is not the job’s last résumé generation. readResumePlan gives its `runId`. A cover letter needs no answer here: it is in the editor already.',
      )
    if (found.state === 'settled') return already
    if (found.state !== 'waiting') {
      if (!approve && found.state !== 'generating') return already
      throw new ConflictError(nextForProposal(found)!)
    }
    const { open, region } = found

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
