import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  InterviewIdInput,
  ReadingResult,
  SaveReadingInput,
  StartReadingInput,
} from '../../interviews/interview.schemas.js'
import { readingWork } from '../../interviews/interview-view.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'
import {
  transcriptOf,
  ReadingAnswer,
  readingPrompt,
  saveReading,
  tooLong,
} from '../../interviews/read-transcript.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'

export const startReadingTask = pikkuSessionlessFunc({
  description: 'Give the transcript to the assistant to find questions, requirements and answers.',
  auth: false,
  input: StartReadingInput,
  output: StartedTextTask,
  func: async ({ kysely }, { interviewId, revision, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const { transcript } = await transcriptOf(kysely, interviewId, revision)
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: readingPrompt(transcript),
        schema: ReadingAnswer,
        effort: 'high',
        tools: [],
        deadlineMs: 20 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveInterviewReading = pikkuSessionlessFunc({
  description: 'Check every quote against the transcript and save the items it backs up.',
  auth: false,
  input: SaveReadingInput,
  output: ReadingResult,
  func: async ({ kysely }, { interviewId, revision, task }) =>
    saveReading(kysely, { interviewId, revision }, await collectTask(kysely, task, ReadingAnswer)),
})

export const startInterviewReading = pikkuSessionlessFunc({
  description: 'Read a transcript that has not been read, or whose last reading failed.',
  tags: ['outbound'],
  auth: false,
  input: InterviewIdInput,
  func: async ({ kysely, workflowService }, { interviewId }, { rpc }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const { extractionState } = await kysely
      .selectFrom('jobApplierInterviews')
      .select('extractionState')
      .where('id', '=', interviewId)
      .executeTakeFirstOrThrow()
    const { revision, transcript } = await transcriptOf(kysely, interviewId)
    if (extractionState === 'done' || tooLong(transcript.segments)) return
    const next = await nextRun(
      { kysely, workflowService },
      { ...readingWork(interviewId, revision), again: 'when-finished' },
    )
    if (!next.start) return
    try {
      await rpc.startWorkflow('readInterviewTranscript', { interviewId, revision }, next.start)
    } catch (error) {
      if (!(await workflowService.getRun(next.runId))) throw error
    }
  },
})
