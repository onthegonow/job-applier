import { join } from 'node:path'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import {
  AssessmentView,
  Citations,
  type CitationChange,
  type Criterion,
  type Subject,
  type AssessmentResult,
  type AssessmentInput,
} from './assessment.schemas.js'
import {
  applicationFolder,
  lockedApplication,
  readJson,
  writeJson,
  jobApplierPaths,
  loadJob,
  pathExists,
} from './storage.js'
import { randomUUID } from 'node:crypto'

type Key = z.infer<typeof Subject>
const file = (key: Key, paths = jobApplierPaths()) =>
  join(applicationFolder(key.jobId, paths), 'assessment-' + key.document + '.json')
export function assessment(key: Key, paths = jobApplierPaths()) {
  const data = readJson<unknown>(file(key, paths), null)
  return data ? AssessmentView.parse(data) : null
}
const citationFile = (key: Key, paths = jobApplierPaths()) =>
  join(applicationFolder(key.jobId, paths), 'citations-' + key.document + '.json')
function citations(key: Key, paths = jobApplierPaths()) {
  return Citations.parse(readJson(citationFile(key, paths), []))
}
export function readReview(key: Key, paths = jobApplierPaths()) {
  return { review: assessment(key, paths), citations: citations(key, paths) }
}
type Requirement = z.infer<typeof Criterion>
export const matches = (a: Requirement, b: Requirement) =>
  a.text === b.text && a.quote === b.quote && a.group === b.group

function currentPassage(citation: z.infer<typeof Citations>[number], text: string) {
  const { quote, start } = citation
  if (text.startsWith(quote, start)) return true
  const at = text.indexOf(quote)
  return at >= 0 && at === text.lastIndexOf(quote)
}

// Individual changes commute across different passages and replay safely under the job lock.
export async function changeCitation(
  input: z.infer<typeof CitationChange>,
  paths = jobApplierPaths(),
) {
  loadJob(input.jobId, paths)
  return lockedApplication(applicationFolder(input.jobId, paths), () => {
    const saved = citations(input, paths)
    const { citation, action, text } = input
    const index = saved.findIndex(
      (c) =>
        matches(c.criterion, citation.criterion) &&
        c.quote === citation.quote &&
        (c.start === citation.start ||
          (action === 'add' &&
            text &&
            currentPassage(c, text) &&
            text.indexOf(c.quote) === text.lastIndexOf(c.quote))),
    )
    if (action === 'add') {
      if (!text?.startsWith(citation.quote, citation.start))
        throw new Error('Select an exact passage from this document.')
      if (index === -1) saved.push(citation)
    } else if (index !== -1) saved.splice(index, 1)
    writeJson(citationFile(input, paths), saved)
    return { review: assessment(input, paths), citations: saved }
  })
}

export async function pendingAssessments(db: Kysely<DB>, paths = jobApplierPaths()) {
  const jobs = await db.selectFrom('jobApplierJobs').select('jobId').execute()
  const requests: Key[] = []
  for (const { jobId } of jobs) {
    if (!pathExists(applicationFolder(jobId, paths))) continue
    for (const document of ['us', 'eu', 'us-main', 'eu-main', 'eu-enterprise', 'letter'] as const) {
      const key = { jobId, document }
      if (assessment(key, paths)?.pending) requests.push(key)
    }
  }
  return { requests }
}
// A document is evaluated only on an explicit request. Editing the current document
// cannot silently update the text or the reviewer's evidence in this snapshot.
export async function requestAssessment(
  input: z.infer<typeof AssessmentInput>,
  paths = jobApplierPaths(),
  dispatch?: 'background',
  /** Leaves an assessment that is there as it is. */
  onlyFirst = false,
) {
  loadJob(input.jobId, paths)
  return lockedApplication(applicationFolder(input.jobId, paths), () => {
    const there = onlyFirst && assessment(input, paths)
    if (there) return { review: there, citations: citations(input, paths) }
    const saved = citations(input, paths)
    const criteria = input.criteria.map((criterion) => ({
      ...criterion,
      priorityQuotes: [
        ...new Set(
          saved
            .filter((c) => matches(c.criterion, criterion) && currentPassage(c, input.text))
            .map((c) => c.quote),
        ),
      ],
    }))
    const review = AssessmentView.parse({
      ...input,
      criteria,
      revision: randomUUID(),
      findings: [],
      pending: true,
      dispatch,
    })
    writeJson(file(input, paths), review)
    return { review, citations: saved }
  })
}
/** The findings in order, or null unless every requirement has one with exact quotes. */
export function checkedFindings(
  review: Pick<z.infer<typeof AssessmentView>, 'criteria' | 'text'>,
  answer: z.infer<typeof AssessmentResult>['findings'],
) {
  const findings = [...answer].sort((a, b) => a.number - b.number)
  const wrong =
    findings.length !== review.criteria.length ||
    findings.some(
      (f, i) =>
        f.number !== i + 1 ||
        !f.reason.trim() ||
        (f.status === 'covered' && !f.quotes.length) ||
        (f.status === 'missing' && f.quotes.length) ||
        f.quotes.some((quote) => !review.text.includes(quote)),
    )
  return wrong ? null : findings
}
export async function completeAssessment(
  input: z.infer<typeof AssessmentResult>,
  paths = jobApplierPaths(),
) {
  return lockedApplication(applicationFolder(input.jobId, paths), () => {
    const review = assessment(input, paths)
    if (!review?.pending || input.revision !== review.revision)
      throw Error('This review was already completed or replaced.')
    const findings = checkedFindings(review, input.findings)
    if (!findings)
      throw Error(
        'Provide exactly one assessment per requirement with exact supporting document text.',
      )
    const result = { ...review, findings, pending: false }
    writeJson(file(input, paths), result)
    return { review: result, citations: citations(input, paths) }
  })
}
