import { generatedLetter } from './generated-letter.js'
import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { goesOnByItself } from '../lib/lost-runs.js'
import { hasEnded, nextRun } from '../lib/start-once.js'
import { currentAssessment, indexPassages, keepAssessment, unjudged } from './document-evidence.js'
import { editorSnapshot, resume } from './drafts.js'
import { keepLetterFindings, readDraft } from './letters.js'
import { resumeLines, runPath } from './outline.js'
import { DocumentContext, Proposal, type DocumentKey } from './outline.schemas.js'
import { digest, jobApplierPaths, readJson } from './storage.js'
import { needsLetter } from './tracker.js'
import { JobState } from './tracker.schemas.js'

type Services = Pick<SingletonServices, 'kysely'> &
  Partial<Pick<SingletonServices, 'workflowService'>>
type Key = z.infer<typeof DocumentKey>
type Written = z.infer<typeof Proposal>

/** The run that does the work of a generation that restarts of the app had cut off for good. */
export const generatedAgain = (runId: string) => ({
  workflow: 'generateReviewedDocument',
  key: 'again:' + runId,
})

/** The newest run of a generation: the one a page knows, or the one that went on with its work. */
export async function newestGeneration(
  { kysely, workflowService }: Pick<SingletonServices, 'kysely' | 'workflowService'>,
  runId: string,
): Promise<string> {
  const { runId: next, start } = await nextRun(
    { kysely, workflowService },
    { ...generatedAgain(runId), again: 'never' },
  )
  return start ? runId : newestGeneration({ kysely, workflowService }, next)
}

/**
 * Where the last generation of a document stands. Pikku's run holds the proposal, and the saved
 * document says what became of it.
 */
export type ProposalState = Key & { runId: string } & (
    | { state: 'generating' | 'failed' }
    /** `rejected`: its reviewer did not pass it. */
    | { state: 'rejected' | 'settled'; proposal: Written }
    | {
        state: 'waiting'
        proposal: Written
        /** What the generation was started with. `writtenFrom` has what the writer was given. */
        data: z.infer<typeof DocumentContext>
        /** The changes nobody has decided on, for a résumé. */
        open: Written['changes']
      }
  )

/**
 * Whether a change can still be offered for this text. One whose line says something else than when
 * it was written cannot, as in the editor's `resumeSuggestions`.
 */
export const fits = (
  fields: Record<string, string>,
  { field, text, original, placeholder }: Written['changes'][number],
) =>
  Object.hasOwn(fields, field) &&
  (fields[field] === text ? !!placeholder : original === undefined || fields[field] === original)

/** The changes that the editor still shows as suggestions. */
async function openChanges({ id, region, changes }: Written, runId: string, root: string) {
  const { fields, resolved } = await resume(region === 'EU' ? 'eu' : 'us', undefined, root, id)
  return changes.filter((change) => resolved[change.field] !== runId && fits(fields, change))
}

/** The fields of the changes whose line says neither what it said then nor what they propose. */
export async function rewritten({ id, region, changes }: Written, paths = jobApplierPaths()) {
  const { fields } = await resume(region === 'EU' ? 'eu' : 'us', undefined, paths.root, id)
  return changes
    .filter((change) => !fits(fields, change) && fields[change.field] !== change.text)
    .map(({ field }) => field)
}

const jobState = async (db: SingletonServices['kysely'], jobId: string) => {
  const row = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  return row ? JobState.parse(JSON.parse(row.dataJson)) : undefined
}

export async function documentProposal(
  { kysely, workflowService }: Services,
  key: Key,
  paths = jobApplierPaths(),
): Promise<ProposalState | null> {
  const { id, document, region } = key
  const runId = readJson<string | null>(runPath(key, paths), null)
  const run = runId && (await workflowService?.getRun(runId))
  if (!run) return null
  const at = { id, document, region, runId: run.id }
  if (!hasEnded(run.status) || (await goesOnByItself(kysely, run)))
    return { ...at, state: 'generating' }
  const proposal = Proposal.safeParse(run.output).data
  const data = DocumentContext.safeParse(run.input).data
  if (!proposal || !data) return { ...at, state: 'failed' }
  if (!proposal.eligible) return { ...at, state: 'rejected', proposal }
  if (document === 'resume') {
    const open = await openChanges(proposal, run.id, paths.root)
    return open.length
      ? { ...at, state: 'waiting', proposal, data, open }
      : { ...at, state: 'settled', proposal }
  }
  // The run put it in the editor. It waits only as changes to a text that was there.
  const generated = await generatedLetter(kysely, id)
  return generated?.run === run.id && generated.open
    ? { ...at, state: 'waiting', proposal, data, open: [] }
    : { ...at, state: 'settled', proposal }
}

/**
 * What the writer was given: the requirements that were read after the start, when there were none
 * before. `document.workflow.ts` names this step.
 */
export async function writtenFrom(
  runs: SingletonServices['workflowRunService'],
  runId: string,
  data: z.infer<typeof DocumentContext>,
) {
  const steps = (await runs?.getRunSteps(runId)) ?? []
  const step = steps.find(({ stepName }) => stepName === 'Take in the requirements')
  return DocumentContext.safeParse(step?.result).data ?? data
}

/**
 * Keeps the reviewer's findings as the job's assessment once the résumé says exactly what they are
 * about. In every other case the saved assessment stays, and the page says that the résumé changed.
 */
export async function keepReviewed(
  {
    kysely,
    workflowService,
    workflowRunService,
  }: Pick<SingletonServices, 'kysely' | 'workflowService' | 'workflowRunService'>,
  { jobId, region, runId }: { jobId: string; region: 'eu' | 'us'; runId: string },
  paths = jobApplierPaths(),
) {
  const key = { id: jobId, document: 'resume', region: region === 'eu' ? 'EU' : 'US' } as const
  const each = await documentProposal({ kysely, workflowService }, key, paths)
  if (each?.runId !== runId || (each.state !== 'waiting' && each.state !== 'settled')) return
  const { text, validation } = each.proposal
  const saved = editorSnapshot(region, paths.root, jobId)
  const spaced = (line: string) => line.replace(/\s+/gu, ' ').trim()
  if (resumeLines(saved).text !== text.split('\n').map(spaced).join('\n')) return
  const given = DocumentContext.parse((await workflowService?.getRun(runId))?.input)
  const data = await writtenFrom(workflowRunService, runId, given)
  // Headings of the posting stand in for requirements that nobody read. They are not judged.
  if (data.estimated || !data.requirements.length) return
  const now = { ...data, resume: text, version: digest(saved.raw) }
  if (currentAssessment(now, paths, true)) return
  await keepAssessment(kysely, unjudged(now, paths), validation.findings, undefined, paths)
}

/** The same for a letter: once it says exactly what its reviewer read, the findings are about it. */
export async function keepReviewedLetter(
  {
    kysely,
    workflowService,
    workflowRunService,
  }: Pick<SingletonServices, 'kysely' | 'workflowService' | 'workflowRunService'>,
  jobId: string,
) {
  const { current, version } = readDraft(jobId, jobApplierPaths())
  const generated = await generatedLetter(kysely, jobId)
  const run = generated && (await workflowService?.getRun(generated.run))
  const result = run && Proposal.safeParse(run.output).data
  if (!run || !result || result.text !== current?.text) return
  const data = await writtenFrom(workflowRunService, run.id, DocumentContext.parse(run.input))
  keepLetterFindings(result, data.requirements)
  await indexPassages(kysely, data, result, version)
}

/** The generations of one of a job's documents, on either side of the editor. */
export async function documentProposals(
  services: Services,
  id: string,
  document: Key['document'],
  paths = jobApplierPaths(),
) {
  const each = await Promise.all(
    (['EU', 'US'] as const).map((region) =>
      documentProposal(services, { id, document, region }, paths),
    ),
  )
  return each.filter((state) => state !== null)
}

const names = { resume: 'tailored résumé', letter: 'cover letter' } as const
const input = ({ id, document, region, runId }: Key & { runId: string }) =>
  JSON.stringify({ id, document, region, runId })

/** What comes next for a document that is not in use yet, for the assistant. Null when nothing does. */
export function nextForProposal(each: ProposalState | undefined): string | null {
  if (!each) return null
  const name = names[each.document]
  switch (each.state) {
    case 'generating':
      return `The ${name} for this job is still being written. Look with getDocumentGeneration (${input(each)}) until it is ready, and show it to the person.`
    case 'waiting':
      if (each.document === 'letter')
        return `A new cover letter for this job is in the editor, as suggestions on the saved one. Show it to the person with getDocumentGeneration (${input(each)}). They accept or reject its changes on the Cover letter page.`
      return `A ${name} for this job is written and waits for the person’s yes. Show it to them with getDocumentGeneration (${input(each)}), then call decideDocumentProposal with their answer.`
    case 'rejected':
      return `The last ${name} for this job did not pass its own review, so it is not used. Tell the person why, and call startDocumentGeneration for a new one.${each.proposal.validation.concerns.map((concern) => ' ' + concern).join('')}`
    case 'failed':
      return `The last ${name} for this job could not be written. getDocumentGeneration (${input(each)}) says why.`
    case 'settled':
      return null
  }
}

/** The one that matters most when a job has generations for both sides. */
export const mostUrgent = (all: ProposalState[]) =>
  (['generating', 'waiting', 'rejected', 'failed'] as const)
    .map((state) => all.find((each) => each.state === state))
    .find(Boolean)

/**
 * What this job's documents need before its application can be prepared. `open`: one is being written
 * or waits for the person. Otherwise a letter that was asked for is missing. A step they marked as
 * complete waits for nobody, as in the list of what needs them.
 */
export async function unsettledDocuments(
  {
    kysely,
    catalogSheets,
    workflowService,
  }: Pick<SingletonServices, 'kysely' | 'catalogSheets' | 'workflowService'>,
  jobId: string,
): Promise<{ open: boolean; next: string } | null> {
  const completed = (await jobState(kysely, jobId))?.completed ?? []
  for (const document of ['resume', 'letter'] as const) {
    const all = await documentProposals({ kysely, workflowService }, jobId, document)
    const open = all.filter(
      ({ state }) =>
        state === 'generating' || (state === 'waiting' && !completed.includes(document)),
    )
    if (open.length)
      return {
        open: true,
        next: nextForProposal(mostUrgent(open)) + ' Prepare the application after that.',
      }
    if (document === 'resume' || completed.includes(document)) continue
    const written = readDraft(jobId, jobApplierPaths()).current?.text.trim()
    if (written) continue
    if (await needsLetter(catalogSheets, jobId))
      return {
        open: false,
        next:
          (nextForProposal(mostUrgent(all)) ??
            'This application needs a cover letter and none is written yet. Read readLetterOutline, then call startDocumentGeneration with `document: letter`.') +
          ' Prepare the application after that, or once the person has marked the letter step as complete.',
      }
  }
  return null
}

export async function assertDocumentsSettled(
  services: Parameters<typeof unsettledDocuments>[0],
  jobId: string,
) {
  const unsettled = await unsettledDocuments(services, jobId)
  if (unsettled) throw new ConflictError(unsettled.next)
}
