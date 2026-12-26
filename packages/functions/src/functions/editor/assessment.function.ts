import { editApplication } from '../../job-applier/submission.js'
import { enqueue } from '../../job-applier/codex-queue.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { refuseInPreview } from '../../lib/preview.js'
import {
  Subject,
  CitationChange,
  AssessmentInput,
  AssessmentResult,
  AssessmentResponse,
  PendingAssessments,
  NoAssessmentInput,
} from '../../job-applier/assessment.schemas.js'
import {
  readReview,
  changeCitation,
  requestAssessment,
  completeAssessment,
  pendingAssessments,
} from '../../job-applier/assessment.js'
import {
  AnalyzeJobInput,
  ExtractionRequest,
  PostingContext,
  RequirementCheckpoint,
} from '../../job-applier/requirement.schemas.js'
import { extractionContext, acceptExtraction } from '../../job-applier/requirements.js'

export const readExtractionContext = pikkuSessionlessFunc({
  description: 'Read the exact archived posting and matching catalog candidates for Codex.',
  auth: false,
  readonly: true,
  input: AnalyzeJobInput,
  output: PostingContext,
  func: async ({ catalogSheets }, { jobId }) => extractionContext(catalogSheets, jobId),
})
export const applyReviewedExtraction = pikkuSessionlessFunc({
  description: 'Check a Codex extraction against the selected archive before saving.',
  auth: false,
  input: ExtractionRequest,
  output: RequirementCheckpoint,
  func: async ({ catalogSheets, kysely }, data) =>
    editApplication(kysely, data.jobId, () => acceptExtraction(catalogSheets, data)),
})
export const readDocumentAssessment = pikkuSessionlessFunc({
  description: 'Read the last requested assessment for this document.',
  auth: false,
  readonly: true,
  input: Subject,
  output: AssessmentResponse,
  func: async (_, data) => readReview(data),
})
export const editDocumentCitation = pikkuSessionlessFunc({
  description: 'Save or remove one selected passage independently of scoring and document edits.',
  auth: false,
  input: CitationChange,
  output: AssessmentResponse,
  func: async ({ kysely }, data) => editApplication(kysely, data.jobId, () => changeCitation(data)),
})
export const requestDocumentAssessment = pikkuSessionlessFunc({
  description: 'Queue one explicitly requested assessment of a saved draft.',
  auth: false,
  input: AssessmentInput,
  output: AssessmentResponse,
  func: async ({ kysely, logger }, data, { rpc }) => {
    refuseInPreview()
    const saved = await editApplication(kysely, data.jobId, () => requestAssessment(data))
    const ticket = { jobId: data.jobId, requestId: saved.review.revision }
    await enqueue(kysely, { ...ticket, kind: 'review', document: data.document })
    await rpc
      .startWorkflow('dispatchCodex', ticket)
      .catch(() => logger.warn('Assessment queued for recovery.'))
    return saved
  },
})
export const finishDocumentAssessment = pikkuSessionlessFunc({
  description: 'Check Codex coverage and exact citations against the requested document revision.',
  auth: false,
  input: AssessmentResult,
  output: AssessmentResponse,
  func: async ({ kysely }, data) =>
    editApplication(kysely, data.jobId, () => completeAssessment(data)),
})
export const listPendingAssessments = pikkuSessionlessFunc({
  description: 'List explicit document review requests awaiting Codex.',
  auth: false,
  readonly: true,
  input: NoAssessmentInput,
  output: PendingAssessments,
  func: async () => pendingAssessments(),
})
