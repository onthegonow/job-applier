import { join } from 'node:path'
import type { z } from 'zod'
import {
  AssessmentView,
  type Subject,
  type AssessmentResult,
  type AssessmentInput,
} from './assessment.schemas.js'
import {
  applicationFolder,
  lockedApplication,
  readJson,
  writeJson,
  loadCatalog,
  jobApplierPaths,
  loadJob,
} from './storage.js'
import { randomUUID } from 'node:crypto'

type Key = z.infer<typeof Subject>
const file = (key: Key, paths = jobApplierPaths()) =>
  join(applicationFolder(key.jobId, paths), 'assessment-' + key.document + '.json')
export function assessment(key: Key, paths = jobApplierPaths()) {
  const data = readJson<unknown>(file(key, paths), null)
  return data ? AssessmentView.parse(data) : null
}
export function pendingAssessments(paths = jobApplierPaths()) {
  const requests: Key[] = []
  for (const jobId of Object.keys(loadCatalog(paths)))
    for (const document of ['us', 'eu', 'us-main', 'eu-main', 'letter'] as const) {
      const key = { jobId, document }
      if (assessment(key, paths)?.pending) requests.push(key)
    }
  return { requests }
}
// A document is evaluated only on an explicit request. Editing the current document
// cannot silently update the text or the reviewer's evidence in this snapshot.
export async function requestAssessment(
  input: z.infer<typeof AssessmentInput>,
  paths = jobApplierPaths(),
) {
  loadJob(input.jobId, paths)
  return lockedApplication(applicationFolder(input.jobId, paths), () => {
    const review = AssessmentView.parse({
      ...input,
      revision: randomUUID(),
      findings: [],
      pending: true,
    })
    writeJson(file(input, paths), review)
    return { review }
  })
}
export async function completeAssessment(
  input: z.infer<typeof AssessmentResult>,
  paths = jobApplierPaths(),
) {
  return lockedApplication(applicationFolder(input.jobId, paths), () => {
    const review = assessment(input, paths)
    if (!review?.pending || input.revision !== review.revision)
      throw Error('This review was already completed or replaced.')
    const findings = [...input.findings].sort((a, b) => a.number - b.number)
    if (
      findings.length !== review.criteria.length ||
      findings.some(
        (f, i) =>
          f.number !== i + 1 ||
          !f.reason.trim() ||
          (f.status === 'covered' && !f.quotes.length) ||
          (f.status === 'missing' && f.quotes.length) ||
          f.quotes.some((quote) => !review.text.includes(quote)),
      )
    )
      throw Error(
        'Provide exactly one assessment per requirement with exact supporting document text.',
      )
    const result = { ...review, findings, pending: false }
    writeJson(file(input, paths), result)
    return { review: result }
  })
}
