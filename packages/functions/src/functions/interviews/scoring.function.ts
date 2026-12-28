import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  InterviewIdInput,
  ReadingInput,
  SaveReadingInput,
  ScoringResult,
  StartReadingInput,
} from '../../interviews/interview.schemas.js'
import { lastRun, scoringWork } from '../../interviews/interview-view.js'
import { transcriptOf } from '../../interviews/read-transcript.js'
import { candidateEvidence } from '../../interviews/candidate-evidence.js'
import {
  itemsOf,
  saveScores,
  scorable,
  ScoringAnswer,
  scoringPrompt,
} from '../../interviews/scoring.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

export const startScoringTask = pikkuSessionlessFunc({
  description: 'Give the answers, the transcript and the résumé to the assistant to score.',
  auth: false,
  input: StartReadingInput,
  output: StartedTextTask,
  func: async (
    { kysely, content, catalogSheets },
    { interviewId, revision, provider },
    { workflowStep },
  ) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const { transcript } = await transcriptOf(kysely, interviewId, revision)
    const items = await itemsOf(kysely, interviewId)
    const evidence = await candidateEvidence({ kysely, content, catalogSheets }, interviewId)
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: scoringPrompt(items, transcript, evidence),
        schema: ScoringAnswer,
        effort: 'high',
        tools: [],
        deadlineMs: 20 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveInterviewScores = pikkuSessionlessFunc({
  description: 'Check every example against the résumé and notes, then save the scores.',
  auth: false,
  input: SaveReadingInput,
  output: ScoringResult,
  func: async (
    { kysely, content, catalogSheets },
    { interviewId, revision, task },
    { workflowStep },
  ) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const answer = await collectTask(kysely, task, ScoringAnswer)
    const evidence = await candidateEvidence({ kysely, content, catalogSheets }, interviewId)
    const { runId } = workflowStep
    return saveScores(kysely, { interviewId, revision, runId }, answer, evidence)
  },
})

export const startInterviewScoring = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Score the answers of one interview, or score them again, for example after the résumé changed. Give the interview’s ID from readInterviewPrep. The result is in readInterviewScores once its state is done.',
  tags: ['outbound'],
  auth: false,
  input: InterviewIdInput,
  func: async ({ kysely, workflowService }, { interviewId }, { rpc }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const { revision } = await transcriptOf(kysely, interviewId)
    if (!(await itemsOf(kysely, interviewId)).some(scorable))
      throw new ConflictError('This interview has no answers to score yet.')
    const next = await nextRun(
      { kysely, workflowService },
      { ...scoringWork(interviewId, revision), again: 'when-finished' },
    )
    if (!next.start) return
    try {
      await rpc.startWorkflow('scoreInterviewAnswers', { interviewId, revision }, next.start)
    } catch (error) {
      if (!(await workflowService.getRun(next.runId))) throw error
    }
  },
})

export const scoreAfterReading = pikkuSessionlessFunc({
  description:
    'Start the first scoring of a finished reading. A repeated step starts no second one.',
  auth: false,
  input: ReadingInput,
  func: async ({ kysely, workflowService }, { interviewId, revision }, { rpc }) => {
    // A newer transcript has a reading of its own, and that one starts its scoring.
    if ((await transcriptOf(kysely, interviewId)).revision !== revision) return
    if (!(await itemsOf(kysely, interviewId)).some(scorable)) return
    if (await lastRun({ kysely, workflowService }, scoringWork(interviewId, revision))) return
    await rpc.invoke('startInterviewScoring', { interviewId })
  },
})
