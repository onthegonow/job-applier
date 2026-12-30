import type { z } from 'zod'
import { ConflictError, NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { hasEnded } from '../lib/start-once.js'
import { currentAssessment, keepAssessment, unjudged } from './document-evidence.js'
import { editorSnapshot, resume } from './drafts.js'
import { letterSource, readDraft } from './letters.js'
import { resumeLines, runPath } from './outline.js'
import { DocumentContext, Proposal, type DocumentKey } from './outline.schemas.js'
import { digest, jobApplierPaths, readJson } from './storage.js'
import { needsLetter } from './tracker.js'
import { JobState } from './tracker.schemas.js'

type Services = Pick<SingletonServices, 'kysely'> &
  Partial<Pick<SingletonServices, 'workflowService'>>
type Key = z.infer<typeof DocumentKey>
type Written = z.infer<typeof Proposal>

/**
 * Where the last generation of a document stands. Pikku's run holds the proposal, and the saved
 * document says what became of it. Only a no to a letter leaves no other trace.
 */
export type ProposalState = Key & { runId: string } & (
    | { state: 'generating' | 'failed' }
    /** `rejected`: its reviewer did not pass it. `outdated`: what it was written from changed. */
    | { state: 'rejected' | 'outdated' | 'settled'; proposal: Written }
    | {
        state: 'waiting'
        proposal: Written
        /** What the generation was started with. `writtenFrom` has what the writer was given. */
        data: z.infer<typeof DocumentContext>
        /** The changes nobody has decided on, for a résumé. */
        open: Written['changes']
      }
  )

function letterState(proposal: Written, paths = jobApplierPaths()) {
  const { current, version } = readDraft(proposal.id, paths)
  if (proposal.appliedVersion || current?.text === proposal.text) return 'settled'
  // An empty letter that was only opened holds nothing to lose.
  if (current?.text.trim() && version !== proposal.version) return 'outdated'
  try {
    return letterSource(proposal.id, proposal.region, paths) === proposal.source
      ? 'waiting'
      : 'outdated'
  } catch {
    // Without its posting or résumé it cannot be checked, and so not be saved either.
    return 'outdated'
  }
}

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

/** Records the person's no to a letter that was not saved. A newer generation is a new question. */
export const declineLetter = (db: SingletonServices['kysely'], jobId: string, runId: string) =>
  db.transaction().execute(async (tx) => {
    const { dataJson } = await tx
      .selectFrom('jobApplierApplications')
      .select('dataJson')
      .where('jobId', '=', jobId)
      .executeTakeFirstOrThrow(() => new NotFoundError('No such job is tracked.'))
    const state = JobState.parse(JSON.parse(dataJson))
    await tx
      .updateTable('jobApplierApplications')
      .set((eb) => ({
        dataJson: JSON.stringify({ ...state, declinedLetter: runId }),
        version: eb('version', '+', 1),
      }))
      .where('jobId', '=', jobId)
      .execute()
  })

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
  if (!hasEnded(run.status)) return { ...at, state: 'generating' }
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
  const declined = (await jobState(kysely, id))?.declinedLetter === run.id
  const state = declined ? 'settled' : letterState(proposal, paths)
  return state === 'waiting'
    ? { ...at, state, proposal, data, open: [] }
    : { ...at, state, proposal }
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
      return `A ${name} for this job is written and waits for the person’s yes. Show it to them with getDocumentGeneration (${input(each)}), then call decideDocumentProposal with their answer.`
    case 'rejected':
      return `The last ${name} for this job did not pass its own review, so it is not used. Tell the person why, and call startDocumentGeneration for a new one.${each.proposal.validation.concerns.map((concern) => ' ' + concern).join('')}`
    case 'outdated':
      return `The last ${name} for this job was written before its résumé, posting or text changed, so it is not used. Call startDocumentGeneration for a new one.`
    case 'failed':
      return `The last ${name} for this job could not be written. getDocumentGeneration (${input(each)}) says why.`
    case 'settled':
      return null
  }
}

/** The one that matters most when a job has generations for both sides. */
export const mostUrgent = (all: ProposalState[]) =>
  (['generating', 'waiting', 'rejected', 'outdated', 'failed'] as const)
    .map((state) => all.find((each) => each.state === state))
    .find(Boolean)

/**
 * What this job's documents need before its application can be prepared. `open`: one is being written
 * or waits for the person. Otherwise a letter that was asked for is missing. A step they marked as
 * complete waits for nobody, as in the list of what needs them, and their no to the last letter
 * counts as an answer.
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
    // Settled without a saved text means that the person said no to it.
    if (written || all.some(({ state }) => state === 'settled')) continue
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
