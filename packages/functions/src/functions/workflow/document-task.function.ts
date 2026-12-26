import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  acceptDraft,
  acceptReview,
  draftTask,
  reviewTask,
} from '../../job-applier/document-model.js'
import {
  DraftAnswer,
  DraftRequest,
  Proposal,
  ReviewAnswer,
  ReviewRequest,
  Written,
} from '../../job-applier/outline.schemas.js'
import { collectTask, startTask } from '../../providers/registry.js'
import type { TaskRequest } from '../../providers/contract.js'
import { StartedTextTask } from '../assistant/text-task.schemas.js'

/** One text task under the step's own key, so a step that runs again finds what it started. */
function request<T>(
  step: { invocationId: string; runId: string } | undefined,
  task: Pick<TaskRequest<T>, 'prompt' | 'effort' | 'deadlineMs'> & { schema: z.ZodType<T> },
): TaskRequest<T> {
  if (!step) throw new ConflictError('This runs only as a workflow step')
  return {
    ...task,
    taskId: step.invocationId,
    runId: step.runId,
    capability: 'text',
    tools: [],
    signal: new AbortController().signal,
  }
}

export const startDocumentDraft = pikkuSessionlessFunc({
  description: 'Give the frozen prompt, résumé and ranked evidence to the writer.',
  auth: false,
  input: DraftRequest,
  output: StartedTextTask,
  func: async ({ kysely }, { provider, data }, { workflowStep }) =>
    startTask(kysely, request(workflowStep, draftTask(data)), provider),
})
export const saveDocumentDraft = pikkuSessionlessFunc({
  description: 'Collect the draft and check it against the document.',
  auth: false,
  input: DraftAnswer,
  output: Written,
  func: async ({ kysely }, { data, task }) =>
    acceptDraft(data, await collectTask(kysely, task, draftTask(data).schema)),
})
export const startDocumentReview = pikkuSessionlessFunc({
  description: 'Give the draft to one independent reviewer, who amends it and cites the result.',
  auth: false,
  input: ReviewRequest,
  output: StartedTextTask,
  func: async ({ kysely }, { provider, data }, { workflowStep }) =>
    startTask(kysely, request(workflowStep, reviewTask(data)), provider),
})
export const saveDocumentReview = pikkuSessionlessFunc({
  description: 'Collect the review, check every citation and keep the amended document.',
  auth: false,
  input: ReviewAnswer,
  output: Proposal,
  func: async ({ kysely }, { data, task }, { rpc }) => {
    const answer = await collectTask(kysely, task, reviewTask(data).schema)
    return rpc.invoke('adoptReviewedDocument', { data, result: acceptReview(data, answer) })
  },
})
