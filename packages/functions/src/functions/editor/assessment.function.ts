import { editApplication } from '../../job-applier/submission.js'
import { queueAssessment, requestRun } from '../../job-applier/codex-queue.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { requireText } from '../../providers/settings.js'
import { nextRun } from '../../lib/start-once.js'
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
import { readJobSearch } from '../../job-applier/onboarding.js'
import { extractionContext, acceptExtraction } from '../../job-applier/requirements.js'

export const readExtractionContext = pikkuSessionlessFunc({
  description: 'Read the exact archived posting and matching catalog candidates for Codex.',
  auth: false,
  readonly: true,
  input: AnalyzeJobInput,
  output: PostingContext,
  func: async ({ catalogSheets, kysely }, { jobId }) =>
    extractionContext(catalogSheets, jobId, undefined, await readJobSearch(kysely)),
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
  tags: ['outbound'],
  auth: false,
  input: AssessmentInput,
  output: AssessmentResponse,
  func: async ({ kysely, logger, workflowService }, data, { rpc }) => {
    requireText()
    // The marker lets the schedule queue this review if the app stops before the next line.
    const saved = await editApplication(kysely, data.jobId, () =>
      requestAssessment(data, undefined, 'background'),
    )
    const ticket = await queueAssessment(kysely, data)
    if (!ticket) return saved
    try {
      const { start } = await nextRun({ kysely, workflowService }, requestRun(ticket))
      if (start) await rpc.startWorkflow('dispatchCodex', ticket, start)
    } catch {
      logger.warn('The review is saved and will start on the next check.')
    }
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
  func: async ({ kysely }) => pendingAssessments(kysely),
})
