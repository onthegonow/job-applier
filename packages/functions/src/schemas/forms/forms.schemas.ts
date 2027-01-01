import { z } from 'zod'
import { StartedTextTask } from '../assistant/text-task.schemas.js'
import { JobId } from '../applications/application-cli.schemas.js'

export const FormKind = z.enum([
  'text',
  'textarea',
  'email',
  'tel',
  'url',
  'number',
  'date',
  'select',
  'multiselect',
  'radio',
  'checkbox',
  'file',
  'other',
])

export const FormId = z.string().regex(/^[a-f0-9]{64}$/)
export const EditableAnswer = z.union([
  z.string().trim().min(1).max(4_000),
  z.array(z.string().trim().min(1).max(500)).min(1).max(100),
])
export const AnswerScope = z.enum(['job', 'global'])
export const AnswerState = z.enum(['draft', 'approved', 'revoked'])
export const Classification = z.enum([
  'professional',
  'contact',
  'job-specific',
  'sensitive',
  'blocked',
])
export const CaptureField = z.object({
  label: z.string().max(800),
  kind: FormKind,
  required: z.boolean(),
  context: z.string().max(800).optional(),
  options: z.array(z.string().max(300)).max(300).optional(),
})
export const FormCapture = z.object({
  url: z.string().url().max(2_048),
  fields: z.array(CaptureField).min(1).max(250),
})
export const CaptureInput = z.object({ jobId: JobId, capture: FormCapture })
export const CaptureOutput = z.object({
  formId: FormId,
  formUrl: z.string(),
  duplicate: z.boolean(),
  questionCount: z.number(),
})
export const FormListInput = z.object({ jobId: JobId })
export const FormRef = FormListInput.extend({ formId: FormId })
export const FormSummary = z.object({
  formId: FormId,
  formUrl: z.string(),
  capturedAt: z.string(),
  fieldCount: z.number(),
  localHtmlFile: z.string(),
})
export const FormListOutput = z.object({ forms: z.array(FormSummary) })
export const ResumeSource = z.object({
  region: z.enum(['eu', 'us']),
  version: FormId,
  fields: z
    .array(z.string().regex(/^t[0-9]+$/))
    .min(1)
    .max(25),
})
export const AnswerRevision = z.object({
  linkedQuestionId: FormId.optional(),
  resumeSource: ResumeSource.optional(),
  answerId: FormId,
  questionId: FormId,
  state: AnswerState,
  scope: AnswerScope,
  formId: FormId.optional(),
  previousAnswerId: FormId.optional(),
  questionVersion: FormId.optional(),
  questionText: z.string().optional(),
  answer: EditableAnswer.nullable(),
  sourceJobId: z.string().nullable(),
  changedAt: z.string(),
  revision: z.number(),
  /** Given by the person's setting for privacy and data storage terms, not for this one field. */
  origin: z.literal('privacySetting').optional(),
})
export const AnswerSuggestion = z.object({
  /** An approved answer, the top of the résumé, or the person's own draft for another job. */
  from: z.enum(['approved', 'resume', 'draft']),
  /** The employer it was given for. Empty for the résumé. */
  company: z.string(),
  sourceLabel: z.string(),
  answerId: FormId.optional(),
  answer: EditableAnswer,
  scope: AnswerScope,
  requiresReview: z.boolean(),
  /** Why it needs a look: approved answers disagree, or a name could be split in two ways. */
  look: z.enum(['differs', 'name']).nullable(),
  sourceJobId: z.string().nullable(),
})

export const AnswerFillInput = z.object({ jobId: JobId })
export const PrivacyAnswers = z.object({
  changed: z.number().describe('Questions that this answered, or whose answer it took back.'),
})
export const FormPreferencesInput = z.object({
  agreeToPrivacyTerms: z
    .boolean()
    .optional()
    .describe('Whether the person agrees to employers’ privacy and data storage terms.'),
})
export const FormPreferences = z.object({
  agreeToPrivacyTerms: z.boolean(),
  /** Epoch milliseconds. Null when the person never decided. */
  changedAt: z.number().nullable(),
})
export const SavedAnswerCount = z.object({
  filled: z.number().describe('Fields that show an earlier answer and wait for a yes.'),
  open: z.number().describe('Fields that no earlier answer fits.'),
})
export const SavedAnswerMatch = SavedAnswerCount.extend({
  ask: z.boolean().describe('Whether an assistant can compare the questions that are left.'),
})
export const AnswerMatchInput = AnswerFillInput.extend({ provider: z.string() })
export const QuestionMatches = z.object({
  matches: z.array(z.object({ field: z.string(), question: z.string() })),
})
export const SaveMatchesInput = AnswerFillInput.extend({ task: StartedTextTask })
export const AnswerFillView = z.object({
  run: SavedAnswerCount.extend({
    runId: z.string(),
    state: z.enum(['running', 'done', 'failed']),
  }).nullable(),
})
export const AnswerFillStarted = AnswerFillView.extend({ started: z.boolean() })
export const FormField = z.object({
  observedLabel: z.string().optional(),
  acceptsLetter: z.boolean(),
  fieldId: FormId,
  questionId: FormId,
  label: z.string(),
  questionVersion: FormId,
  kind: FormKind,
  classification: Classification,
  required: z.boolean(),
  context: z.string(),
  options: z.array(z.string()),
  /** It asks only for a yes to privacy or data storage terms. */
  privacy: z.boolean(),
  suggestion: AnswerSuggestion.optional(),
})
export const FormDetail = FormSummary.extend({
  html: z.string(),
  fields: z.array(FormField),
  /** Only where the company just posted the job for somebody else: who it is with, for an answer. */
  postedFor: z.string().optional(),
})
export const AnswerInput = FormRef.extend({
  resumeSource: ResumeSource.optional(),
  questionId: FormId,
  action: z.enum(['save', 'approve', 'revoke']),
  scope: AnswerScope,
  answer: EditableAnswer.optional(),
  expectedAnswerId: FormId.optional(),
  expectedQuestionVersion: FormId.optional(),
})
export const HistoryInput = FormRef.extend({ questionId: FormId })
export const HistoryOutput = z.object({ answers: z.array(AnswerRevision) })
export const EvidenceOutput = z.object({
  evidence: z.array(
    z.object({
      questionId: FormId,
      answerId: FormId,
      question: z.string(),
      answer: EditableAnswer,
    }),
  ),
})

export const QuestionTableInput = z.object({ jobId: JobId.optional() })
export const QuestionTableRow = z.object({
  questionId: FormId,
  questionVersion: FormId,
  question: z.string(),
  observedQuestion: z.string(),
  jobId: JobId,
  title: z.string(),
  company: z.string(),
  formId: FormId,
  fieldId: FormId,
  formUrl: z.string(),
  kind: FormKind,
  classification: Classification,
  context: z.string(),
  required: z.boolean(),
  options: z.array(z.string()),
  answer: AnswerRevision.optional(),
})
export const QuestionTableOutput = z.object({ records: z.array(QuestionTableRow) })
export const QuestionEditInput = z.object({
  questionId: FormId,
  expectedQuestionVersion: FormId,
  text: z.string().trim().min(1).max(800),
})
export const QuestionEditOutput = z.object({
  questionId: FormId,
  questionVersion: FormId,
  question: z.string(),
  invalidatedAnswers: z.number(),
})

/** A form request that waits for the person. */
export const GoOnInput = z.object({ jobId: JobId, requestId: z.string().uuid() })
export const GoOnOutput = z.object({ goesOn: z.boolean() })
