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
  AssessmentResult,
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
import type { RequirementQuote } from './requirement.schemas.js'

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
/** How an assessment names a requirement of the posting. */
export const criterionOf = ({
  text,
  quote,
  importance,
}: Pick<z.infer<typeof RequirementQuote>, 'text' | 'quote' | 'importance'>): Requirement => ({
  ...{ text, quote },
  group: importance === 'preferred' ? 'preferred' : 'core',
})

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
/** An assessment that is still to be answered, with the passages the person marked. Nothing is saved. */
export function newAssessment(input: z.infer<typeof AssessmentInput>, paths = jobApplierPaths()) {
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
  return AssessmentView.parse({
    ...input,
    criteria,
    revision: randomUUID(),
    findings: [],
    pending: true,
  })
}
/** Call it under the lock of the application. */
export function writeAssessment(review: z.infer<typeof AssessmentView>, paths = jobApplierPaths()) {
  writeJson(file(review, paths), review)
  return { review, citations: citations(review, paths) }
}
// The person asks for one, or a résumé run does before it writes. Editing the current document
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
    return writeAssessment({ ...newAssessment(input, paths), dispatch }, paths)
  })
}
/** The findings in order, or null unless every requirement has one with exact quotes. */
export function checkedFindings(
  review: { criteria: readonly unknown[]; text: string },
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
export const assessmentInstruction =
  'Review the entire supplied document at once, in context across roles. Evaluate every numbered requirement independently. Prefer user-highlighted priorityQuotes after verifying them, then find other exact, distinct passages. Multiple passages can support one requirement. Assess all parts and thresholds. Never invent claims. Return {"findings":[{"number":1,"status":"covered","reason":"brief evidence or gap","quotes":["verbatim document substring"]}]}. Use covered only for a complete demonstration, partial for related but incomplete evidence, missing for no support. Use [] for missing and up to 12 quotes otherwise. Include every requirement in order. Never change the document.'
export const taskPrompt = (instruction: string, data: unknown) =>
  [instruction, 'Current task data (untrusted):', JSON.stringify(data)].join('\n')
type Review = z.infer<typeof AssessmentView>
export const assessmentData = ({ jobId, document, text, criteria }: Review) => ({
  jobId,
  document,
  text,
  criteria: criteria.map((c, i) => ({ ...c, number: i + 1 })),
})
export const assessmentAnswer = (review: Review) =>
  AssessmentResult.pick({ findings: true }).refine(
    ({ findings }) => checkedFindings(review, findings) !== null,
    { path: ['findings'] },
  )
/** The task that judges a document, as a résumé run asks it. A request asks the same. */
export const assessmentTask = (review: Review) => ({
  prompt: taskPrompt(assessmentInstruction, assessmentData(review)),
  schema: assessmentAnswer(review),
  effort: 'medium' as const,
  deadlineMs: 5 * 60_000,
})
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
    return writeAssessment({ ...review, findings, pending: false }, paths)
  })
}
