import { pikkuSessionlessFunc } from '#pikku/function'
import { requireGoogleSheets } from '../../job-applier/google-sheets.js'
import {
  captureSubmissionForm,
  getSubmissionForm,
  listAnswerHistory,
  listApprovedFormEvidence,
  listSubmissionForms,
  reviseSubmissionAnswer,
} from '../../job-applier/forms.js'
import {
  AnswerInput,
  AnswerRevision,
  CaptureInput,
  CaptureOutput,
  EvidenceOutput,
  FormDetail,
  FormListInput,
  FormListOutput,
  FormRef,
  HistoryInput,
  HistoryOutput,
} from './forms.schemas.js'

export const captureLocalSubmissionForm = pikkuSessionlessFunc({
  description:
    'Archive a redacted application form and deduplicate its questions in Google Sheets.',
  input: CaptureInput,
  output: CaptureOutput,
  func: async ({ googleSheets }, data) =>
    captureSubmissionForm(requireGoogleSheets(googleSheets), data),
})

export const listLocalSubmissionForms = pikkuSessionlessFunc({
  description: 'List captured form revisions for a tracked job.',
  input: FormListInput,
  output: FormListOutput,
  func: async ({ googleSheets }, { jobId }) => ({
    forms: await listSubmissionForms(requireGoogleSheets(googleSheets), jobId),
  }),
})

export const getLocalSubmissionForm = pikkuSessionlessFunc({
  description: 'Read the inert snapshot, form fields and approved suggestions.',
  input: FormRef,
  output: FormDetail,
  func: async ({ googleSheets }, { jobId, formId }) =>
    getSubmissionForm(requireGoogleSheets(googleSheets), jobId, formId),
})

export const editLocalSubmissionAnswer = pikkuSessionlessFunc({
  description: 'Save, approve or revoke an exact answer revision in the tracker.',
  input: AnswerInput,
  output: AnswerRevision,
  func: async ({ googleSheets }, data) =>
    reviseSubmissionAnswer(requireGoogleSheets(googleSheets), data),
})

export const listLocalSubmissionAnswerHistory = pikkuSessionlessFunc({
  description: 'Read the approved and superseded answer revisions for a form question.',
  input: HistoryInput,
  output: HistoryOutput,
  func: async ({ googleSheets }, { jobId, formId, questionId }) => ({
    answers: await listAnswerHistory(requireGoogleSheets(googleSheets), jobId, formId, questionId),
  }),
})

export const listLocalApprovedAnswerEvidence = pikkuSessionlessFunc({
  description: 'Read approved global professional facts for draft review.',
  output: EvidenceOutput,
  func: async ({ googleSheets }) => ({
    evidence: await listApprovedFormEvidence(requireGoogleSheets(googleSheets)),
  }),
})

export const captureLocalSubmissionFormFromStdin = pikkuSessionlessFunc({
  description:
    'Read redacted form fields from standard input and capture them for the tracked job.',
  input: FormListInput,
  output: CaptureOutput,
  func: async ({ googleSheets }, { jobId }) => {
    process.stdin.setEncoding('utf8')
    let input = ''
    for await (const part of process.stdin) {
      input += part
      if (input.length > 250_000) throw new Error('The form capture exceeds 250,000 characters.')
    }
    const data = CaptureInput.parse({ jobId, capture: JSON.parse(input) })
    return captureSubmissionForm(requireGoogleSheets(googleSheets), data)
  },
})
