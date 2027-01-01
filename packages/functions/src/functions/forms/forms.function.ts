import { BadRequestError, ConflictError } from '#pikku/error'
import { rulesFor } from '../../employers/posted-for.js'
import { trackedJob } from '../../job-applier/tracked-jobs.js'
import { goOn } from '../../job-applier/form-steps.js'
import { editApplication } from '../../job-applier/submission.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  captureSubmissionForm,
  editSubmissionQuestion,
  listSubmissionQuestionTable,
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
  GoOnInput,
  GoOnOutput,
  HistoryInput,
  HistoryOutput,
  QuestionEditInput,
  QuestionEditOutput,
  QuestionTableInput,
  QuestionTableOutput,
} from '../../schemas/forms/forms.schemas.js'

export const captureLocalSubmissionForm = pikkuSessionlessFunc({
  description:
    'Archive a redacted application form and deduplicate its questions in the local catalog.',
  input: CaptureInput,
  output: CaptureOutput,
  func: async ({ catalogSheets, kysely }, data) =>
    editApplication(kysely, data.jobId, () => captureSubmissionForm(catalogSheets, data)),
})

export const listLocalSubmissionForms = pikkuSessionlessFunc({
  mcp: true,
  description: 'List captured form revisions for a tracked job.',
  input: FormListInput,
  output: FormListOutput,
  func: async ({ catalogSheets }, { jobId }) => ({
    forms: await listSubmissionForms(catalogSheets, jobId),
  }),
})

export const getLocalSubmissionForm = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read the inert snapshot, form fields and approved suggestions. `postedFor` is there when the company only posted the job for somebody else: follow it in every answer about the employer.',
  input: FormRef,
  output: FormDetail,
  func: async ({ catalogSheets, kysely }, { jobId, formId }) => {
    const [form, job] = await Promise.all([
      getSubmissionForm(catalogSheets, jobId, formId),
      trackedJob(kysely, jobId),
    ])
    return { ...form, postedFor: job && (await rulesFor(kysely, jobId, job.company)) }
  },
})

export const editLocalSubmissionAnswer = pikkuSessionlessFunc({
  mcp: true,
  description: 'Save, approve or revoke an exact answer revision in the tracker.',
  input: AnswerInput,
  output: AnswerRevision,
  func: async ({ catalogSheets, kysely }, data) =>
    editApplication(kysely, data.jobId, () => reviseSubmissionAnswer(catalogSheets, data)),
})

export const listLocalSubmissionAnswerHistory = pikkuSessionlessFunc({
  description: 'Read the approved and superseded answer revisions for a form question.',
  input: HistoryInput,
  output: HistoryOutput,
  func: async ({ catalogSheets }, { jobId, formId, questionId }) => ({
    answers: await listAnswerHistory(catalogSheets, jobId, formId, questionId),
  }),
})

export const listLocalApprovedAnswerEvidence = pikkuSessionlessFunc({
  description: 'Read approved global professional facts for draft review.',
  output: EvidenceOutput,
  func: async ({ catalogSheets }) => ({
    evidence: await listApprovedFormEvidence(catalogSheets),
  }),
})

export const captureLocalSubmissionFormFromStdin = pikkuSessionlessFunc({
  description:
    'Read redacted form fields from standard input and capture them for the tracked job.',
  input: FormListInput,
  output: CaptureOutput,
  func: async ({ catalogSheets, kysely }, { jobId }) => {
    process.stdin.setEncoding('utf8')
    let input = ''
    for await (const part of process.stdin) {
      input += part
      if (input.length > 250_000)
        throw new BadRequestError('The form capture exceeds 250,000 characters.')
    }
    const data = CaptureInput.parse({ jobId, capture: JSON.parse(input) })
    return editApplication(kysely, jobId, () => captureSubmissionForm(catalogSheets, data))
  },
})

export const listLocalSubmissionQuestions = pikkuSessionlessFunc({
  description: 'List captured form questions and current answers by job title.',
  input: QuestionTableInput,
  output: QuestionTableOutput,
  func: async ({ catalogSheets }, { jobId }) => ({
    records: await listSubmissionQuestionTable(catalogSheets, jobId),
  }),
})

export const editLocalSubmissionQuestion = pikkuSessionlessFunc({
  description: 'Edit the local question wording and invalidate answers approved on prior wording.',
  input: QuestionEditInput,
  output: QuestionEditOutput,
  func: async ({ catalogSheets }, data) => editSubmissionQuestion(catalogSheets, data),
})

export const goOnInBrowser = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Go on with a form that waits for the person: they did the human check in the tab of their own browser, or opened and connected that browser. Call it only once the person says so, and never do the check for them. `requestId` follows `request:` in the action item’s `focus`.',
  auth: false,
  input: GoOnInput,
  output: GoOnOutput,
  func: async ({ kysely }, request) => {
    if (!(await goOn(kysely, request)))
      throw new ConflictError('This form does not wait for you any more.')
    return { goesOn: true }
  },
})
