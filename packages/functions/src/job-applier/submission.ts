import { join } from 'node:path'
import { ConflictError } from '#pikku/error'
import type { z } from 'zod'
import type { Store } from './codex-queue.js'
import {
  jobApplierPaths,
  lockedApplication,
  applicationFolder,
  loadJob,
  readJson,
  validateJobId,
} from './storage.js'
import {
  assertResolvedPrompts,
  editorSnapshot,
  hasEditor,
  jobRegion,
  renderDraft,
} from './drafts.js'
import { readDraft } from './letters.js'
import {
  listSubmissionForms,
  getSubmissionForm,
  listSubmissionQuestionTable,
  historicalAnswers,
} from './forms.js'
import {
  SubmissionSnapshot,
  JobState,
  type SubmissionView,
  type TrackerRow,
} from './tracker.schemas.js'
import {
  earlierVersions,
  savedDocuments,
  submissionReview,
  type Services,
} from '../submissions/review.js'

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

// Freeze the saved documents, what they were judged by and discussed with, and the original form
// metadata. Answers stay in their immutable history.
export async function snapshotSubmission(
  services: Services,
  job: z.infer<typeof TrackerRow>,
  paths = jobApplierPaths(),
) {
  const { catalogSheets: store } = services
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
    review: await submissionReview(services, id, region, paths),
    pages,
  })
}
export async function readSubmission(
  services: Services,
  jobId: string,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof SubmissionView>> {
  const row = await services.kysely
    .selectFrom('jobApplierSubmissions')
    .select('snapshotJson')
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  const { review, ...snapshot } = row
    ? SubmissionSnapshot.parse(JSON.parse(row.snapshotJson))
    : { pages: [], region: undefined }
  const region =
    snapshot.region ??
    (jobRegion(jobId, loadJob(jobId, paths), paths) === 'EU' ? ('eu' as const) : ('us' as const))
  const answers = await historicalAnswers(services.catalogSheets)
  for (const page of snapshot.pages)
    for (const field of page.fields)
      if (field.answerId) field.answer = answers.get(field.answerId) ?? undefined
  const kept = 'resume' in snapshot ? snapshot : null
  const now = savedDocuments(jobId, region, paths)
  const shown = (document: 'resume' | 'letter') =>
    kept?.[document]
      ? { content: kept[document], sent: true }
      : { content: now[document], sent: false }
  return {
    snapshot: kept,
    region,
    frozen: !!review,
    review: review ?? (await submissionReview(services, jobId, region, paths)),
    documents: { resume: shown('resume'), letter: shown('letter') },
    versions: earlierVersions(jobId, region, paths),
  }
}
