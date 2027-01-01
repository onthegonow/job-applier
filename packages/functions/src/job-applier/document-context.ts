import { ConflictError } from '#pikku/error'
import type { SingletonServices } from '../application-types.js'
import type { z } from 'zod'
import { DocumentContext, type OutlineKey } from './outline.schemas.js'
import { editorSnapshot, hasEditor, hasPrompts, jobRegion, parentSnapshot } from './drafts.js'
import { baseLetter } from './base-letter.js'
import { planLetter, planResume, tailored } from './outline.js'
import { currentAssessment, savedAnswers, savedNotes } from './document-evidence.js'
import { clientRules, postedFor } from '../employers/posted-for.js'
import { listApprovedFormEvidence } from './forms.js'
import { readJobSearch } from './onboarding.js'
import { editorRequirements } from './requirements.js'
import { treeParent } from './resume-tree.js'
import { resumePreferences } from './resume-reading.js'
import { assertPosting, jobApplierPaths, loadJob, type Region } from './storage.js'
import { permitsLetter } from './tracker.js'
import { trackedJobs } from './tracked-jobs.js'

type Services = Pick<SingletonServices, 'catalogSheets' | 'kysely' | 'content'>
type Key = z.infer<typeof OutlineKey>
async function companyInfo({ kysely }: Services, { id }: Key) {
  const company = await trackedJobs(kysely)
    .select(['c.product', 'c.summary'])
    .where('j.jobId', '=', id)
    .executeTakeFirst()
  const client = company && (await postedFor(kysely, id))
  // What the company that only posted it does is no fact about the employer.
  const employer = !client
    ? company
    : client.clientId &&
      (await kysely
        .selectFrom('jobApplierCompanies')
        .select(['product', 'summary'])
        .where('companyId', '=', client.clientId)
        .executeTakeFirst())
  return {
    companyInfo: employer ? [employer.product, employer.summary].filter(Boolean).join(' ') : '',
    ...(client && { postedFor: clientRules(company.company, client) }),
  }
}
async function evidence(services: Services, input: Key) {
  const [{ requirements, sourceHash }, company, answers] = await Promise.all([
    readJobSearch(services.kysely).then((search) =>
      editorRequirements(services.catalogSheets, input.id, undefined, search),
    ),
    companyInfo(services, input),
    listApprovedFormEvidence(services.catalogSheets),
  ])
  const notes = await savedNotes(
    services.kysely,
    input.id,
    requirements.map((r) => r.id),
  )
  return {
    requirements,
    sourceHash,
    ...company,
    notes,
    answers: answers.map((a) => a.question + ' — ' + a.answer),
  }
}
export type Evidence = Awaited<ReturnType<typeof evidence>>
/**
 * Refuses a résumé that cannot be sent yet, and says when it is not tailored to the job. A job whose
 * region is not settled is left to the preparation, which asks for it.
 */
export async function resumeForReview(
  services: Pick<Services, 'kysely' | 'content'>,
  id: string,
  given?: Region,
  paths = jobApplierPaths(),
) {
  const region = given ?? jobRegion(id, loadJob(id, paths), paths)
  const side = region === 'EU' ? 'eu' : 'us'
  if (!region || !hasEditor(side, paths.root)) return { note: null }
  const copy = editorSnapshot(side, paths.root, id)
  if (hasPrompts(copy.fields))
    throw new ConflictError(
      'The résumé has unresolved [[placeholders]]. The person fills them in or removes them on the Résumé page first.',
    )
  const parent = (await treeParent(services, id, side)) ?? parentSnapshot(side, paths.root, id)
  return {
    note: tailored(copy, parent)
      ? null
      : 'The résumé in it is the untailored one: nothing in it was changed for this job.',
  }
}
export async function context(services: Services, input: Key) {
  assertPosting(input.id)
  if (!(await permitsLetter(services.catalogSheets, input.id)))
    throw new ConflictError('Capture the cover letter field first.')
  const [found, base] = await Promise.all([
    evidence(services, input),
    baseLetter(services.kysely, input),
  ])
  return planLetter(input, { ...found, base })
}
export async function resumeContext(services: Services, input: Key) {
  const [found, { maxPages }, { declined }] = await Promise.all([
    evidence(services, input),
    resumePreferences(services.kysely),
    savedAnswers(services.kysely, input.id),
  ])
  const parent = await treeParent(services, input.id, input.region === 'EU' ? 'eu' : 'us')
  const { view, snapshot } = await planResume(input, { ...found, maxPages }, undefined, parent)
  // An assessment can finish while the page is open, so it is no part of `contextHash`.
  const assessment = currentAssessment(snapshot)
  return {
    view,
    snapshot: {
      ...snapshot,
      ...(assessment && { assessment }),
      ...(declined.length && { declined }),
    },
  }
}

/**
 * What the writer is given once the requirements were read, or could not be. The version stays the
 * one the person started from, so a letter they changed meanwhile is still not replaced.
 */
export async function withRequirements(
  services: Services,
  data: z.infer<typeof DocumentContext>,
  estimated: boolean,
) {
  const key = { id: data.id, region: data.region }
  const fresh =
    data.document === 'resume'
      ? (await resumeContext(services, key)).snapshot
      : await context(services, key).then(({ view, facts }) => ({
          ...facts,
          ...key,
          document: data.document,
          contextHash: view.contextHash,
        }))
  if (!fresh.requirements.length)
    throw new ConflictError('No requirements were found in the job description.')
  return DocumentContext.parse({ ...fresh, version: data.version, estimated })
}
