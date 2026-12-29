import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  acceptDraft,
  acceptReview,
  draftTask,
  reviewTask,
} from '../../job-applier/document-model.js'
import { withRequirements } from '../../job-applier/document-context.js'
import { readExtraction } from '../../requirements/extraction-run.js'
import {
  DocumentContext,
  DraftAnswer,
  DraftRequest,
  Proposal,
  ReviewAnswer,
  ReviewRequest,
  Written,
} from '../../job-applier/outline.schemas.js'
import { recordSuggestions } from '../../learning/learning-store.js'
import { preferencesFor } from '../../learning/preferences.js'
import { collectTask, startTask } from '../../providers/registry.js'
import type { TaskRequest } from '../../providers/contract.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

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

export const takeInRequirements = pikkuSessionlessFunc({
  description:
    'Give the writer the requirements as they are now, and say when they are an estimate.',
  auth: false,
  input: DocumentContext,
  output: DocumentContext,
  func: async ({ kysely, catalogSheets, content, workflowService }, data) => {
    const { count } = await readExtraction({ kysely, catalogSheets, workflowService }, data.id)
    return withRequirements({ kysely, catalogSheets, content }, data, !count)
  },
})
export const startDocumentDraft = pikkuSessionlessFunc({
  description: 'Give the frozen prompt, résumé and ranked evidence to the writer.',
  auth: false,
  input: DraftRequest,
  output: StartedTextTask,
  func: async ({ kysely, logger }, { provider, data }, { workflowStep }) => {
    const preferences = await preferencesFor({ kysely, logger }, data, workflowStep?.runId)
    return startTask(kysely, request(workflowStep, draftTask(data, preferences)), provider)
  },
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
  func: async ({ kysely, logger }, { provider, data }, { workflowStep }) => {
    const preferences = await preferencesFor({ kysely, logger }, data, workflowStep?.runId)
    return startTask(kysely, request(workflowStep, reviewTask(data, preferences)), provider)
  },
})
export const saveDocumentReview = pikkuSessionlessFunc({
  description: 'Collect the review, check every citation and keep the amended document.',
  auth: false,
  input: ReviewAnswer,
  output: Proposal,
  func: async ({ kysely, logger }, { data, task }, { workflowStep }) => {
    // The run's output is the proposal. Only the person's yes puts it in use.
    const result = acceptReview(data, await collectTask(kysely, task, reviewTask(data).schema))
    await recordSuggestions({ kysely, logger }, data, result, workflowStep?.runId)
    return result
  },
})
