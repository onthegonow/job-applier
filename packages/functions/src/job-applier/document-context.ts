import type { SingletonServices } from '../application-types.js'
import type { z } from 'zod'
import type { OutlineKey } from './outline.schemas.js'
import { planLetter, planResume } from './outline.js'
import { savedNotes } from './document-evidence.js'
import { listApprovedFormEvidence } from './forms.js'
import { readJobSearch } from './onboarding.js'
import { editorRequirements } from './requirements.js'
import { resumePreferences } from './resume-reading.js'
import { permitsLetter } from './tracker.js'
import { companyIdFor, readProfile } from './companies.js'
import { jobApplierPaths, loadJob } from './storage.js'

type Services = Pick<SingletonServices, 'catalogSheets' | 'kysely'>
type Key = z.infer<typeof OutlineKey>
async function companyInfo({ kysely }: Services, { id }: Key) {
  const company = await readProfile(kysely, companyIdFor(loadJob(id, jobApplierPaths()).company))
  return [company?.product, company?.summary].filter(Boolean).join(' ')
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
    companyInfo: company,
    notes,
    answers: answers.map((a) => a.question + ' — ' + a.answer),
  }
}
export type Evidence = Awaited<ReturnType<typeof evidence>>
export async function context(services: Services, input: Key) {
  if (!(await permitsLetter(services.catalogSheets, input.id)))
    throw Error('Capture the cover letter field first.')
  return planLetter(input, await evidence(services, input))
}
export async function resumeContext(services: Services, input: Key) {
  const [found, { maxPages }] = await Promise.all([
    evidence(services, input),
    resumePreferences(services.kysely),
  ])
  return planResume(input, { ...found, maxPages })
}
