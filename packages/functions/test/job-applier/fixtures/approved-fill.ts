// A request to fill job 42's form with one approved answer, saved the way the app saves it.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { CaptureInput } from '../../../src/functions/forms/forms.schemas.js'
import {
  captureSubmissionForm,
  getSubmissionForm,
  reviseSubmissionAnswer,
} from '../../../src/job-applier/forms.js'
import type { localSheetStore } from '../../../src/job-applier/local-sheet-store.js'
import type { jobApplierPaths } from '../../../src/job-applier/storage.js'
import { readTracker, updateTracker } from '../../../src/job-applier/tracker.js'

export const page = 'https://example.org/apply'

export async function approvedFill(
  db: Kysely<DB>,
  store: ReturnType<typeof localSheetStore>,
  paths: ReturnType<typeof jobApplierPaths>,
  { jobId = '42', url = page, answer = '7' } = {},
) {
  const capture = { url, fields: [{ label: 'Years', kind: 'number', required: false }] }
  const { formId } = await captureSubmissionForm(
    store,
    CaptureInput.parse({ jobId, capture }),
    paths,
  )
  const { fields } = await getSubmissionForm(store, jobId, formId, paths)
  const meta = { jobId, formId, questionId: fields[0].questionId, scope: 'job' as const }
  const draft = await reviseSubmissionAnswer(store, { ...meta, action: 'save', answer }, paths)
  const approved = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
    paths,
  )
  const { version } = (await readTracker(db, store, paths)).jobs.find((j) => j.id === jobId)!
  const { action } = await updateTracker(
    db,
    store,
    { jobId, version, request: 'fill', formId, answerIds: [approved.answerId] },
    paths,
  )
  return action!
}
