import { join } from 'node:path'
import { ConflictError } from '#pikku/error'
import type { z } from 'zod'
import type { Store } from './codex-queue.js'
import {
  jobApplierPaths,
  lockedApplication,
  applicationFolder,
  readJson,
  validateJobId,
} from './storage.js'
import { assertResolvedPrompts, editorSnapshot, hasEditor, renderDraft } from './drafts.js'
import { readDraft } from './letters.js'
import {
  listSubmissionForms,
  getSubmissionForm,
  listSubmissionQuestionTable,
  historicalAnswers,
} from './forms.js'
import type { GoogleSheetsGateway } from './google-sheets.js'
import { SubmissionSnapshot, JobState, type TrackerRow } from './tracker.schemas.js'

export const submitted = (job: Pick<z.infer<typeof JobState>, 'status' | 'applied'>) =>
  !!job.applied || job.status === 'Applied'
export function applicationWrite<T>(
  jobId: string,
  run: () => Promise<T>,
  paths = jobApplierPaths(),
) {
  validateJobId(jobId)
  return lockedApplication(join(paths.local, 'application-writes', jobId), run)
}
export async function assertOpen(db: Store, jobId: string) {
  const row = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (row && submitted(JobState.parse(JSON.parse(row.dataJson))))
    throw new ConflictError('Already submitted. Steps 1–3 are locked.')
}
export function editApplication<T>(
  db: Store,
  jobId: string | undefined,
  run: () => Promise<T>,
  paths = jobApplierPaths(),
) {
  if (!jobId) return run()
  return applicationWrite(
    jobId,
    async () => {
      await assertOpen(db, jobId)
      return run()
    },
    paths,
  )
}

// Freeze the saved documents and original form metadata. Answers stay in their immutable history.
export async function snapshotSubmission(
  store: GoogleSheetsGateway,
  job: z.infer<typeof TrackerRow>,
  paths = jobApplierPaths(),
) {
  const id = job.id
  const review = readJson<{ region?: string; sha256?: string }>(
    join(applicationFolder(id, paths), 'review.json'),
    {},
  )
  const letter = readDraft(id, paths)
  const region = (review.region ?? letter.current?.region ?? job.region) === 'EU' ? 'eu' : 'us'
  const source =
    job.downloaded && hasEditor(region, paths.root)
      ? editorSnapshot(region, paths.root, id)
      : undefined
  if (source) assertResolvedPrompts(source.fields)
  const questions = await listSubmissionQuestionTable(store, id, paths)
  const forms = await listSubmissionForms(store, id)
  const pages = await Promise.all(
    forms.map(async (form) => {
      const page = await getSubmissionForm(store, id, form.formId, paths)
      const receipt = job.verifiedPages?.find((p) => p.formId === form.formId)
      return {
        formId: form.formId,
        url: form.formUrl,
        fields: page.fields.map((f) => {
          const row = questions.find((r) => r.fieldId === f.fieldId)
          const verified = receipt?.fields.find((r) => r.fieldId === f.fieldId)
          return {
            fieldId: f.fieldId,
            questionId: f.questionId,
            label: f.observedLabel ?? f.label,
            context: f.context,
            kind: f.kind,
            options: f.options,
            required: f.required,
            verified: !!verified,
            answerId:
              verified?.answerId ??
              (row?.answer?.scope === 'job' && row.answer.answer ? row.answer.answerId : undefined),
          }
        }),
      }
    }),
  )
  return SubmissionSnapshot.parse({
    region,
    resume: source ? renderDraft(source.template, source.fields) : '',
    resumeHash: review.sha256,
    letter: job.cover === 'allowed' ? (letter.current?.text ?? '') : '',
    letterVersion: letter.version,
    pages,
  })
}
export async function readSubmission(db: Store, store: GoogleSheetsGateway, jobId: string) {
  const row = await db
    .selectFrom('jobApplierSubmissions')
    .select('snapshotJson')
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (!row) return { snapshot: null }
  const snapshot = SubmissionSnapshot.parse(JSON.parse(row.snapshotJson))
  const answers = await historicalAnswers(store)
  for (const page of snapshot.pages)
    for (const field of page.fields)
      if (field.answerId) field.answer = answers.get(field.answerId) ?? undefined
  return { snapshot }
}
