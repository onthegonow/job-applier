import { editApplication } from '../../job-applier/submission.js'
import { queueAssessment, requestRun, reviewLost } from '../../job-applier/codex-queue.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { requireText } from '../../providers/settings.js'
import { nextRun } from '../../lib/start-once.js'
import {
  Subject,
  CitationChange,
  RequestAssessment,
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
  func: async ({ kysely }, data, { rpc }) => {
    const saved = await editApplication(kysely, data.jobId, () => changeCitation(data))
    await rpc.invoke('keepLinesSoon', { jobId: data.jobId })
    return saved
  },
})
export const requestDocumentAssessment = pikkuSessionlessFunc({
  description: 'Queue one explicitly requested assessment of a saved draft.',
  tags: ['outbound'],
  auth: false,
  input: RequestAssessment,
  output: AssessmentResponse,
  func: async ({ kysely, logger, workflowService }, { onlyFirst, ...data }, { rpc }) => {
    requireText()
    // The marker lets the schedule queue this review if the app stops before the next line.
    const keep = onlyFirst && !(await reviewLost(kysely, data))
    const saved = await editApplication(kysely, data.jobId, () =>
      requestAssessment(data, undefined, 'background', keep),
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
  func: async ({ kysely }, data, { rpc }) => {
    const done = await editApplication(kysely, data.jobId, () => completeAssessment(data))
    await rpc.invoke('keepLinesSoon', { jobId: data.jobId })
    return done
  },
})
export const listPendingAssessments = pikkuSessionlessFunc({
  description: 'List explicit document review requests awaiting Codex.',
  auth: false,
  readonly: true,
  input: NoAssessmentInput,
  output: PendingAssessments,
  func: async ({ kysely }) => pendingAssessments(kysely),
})
