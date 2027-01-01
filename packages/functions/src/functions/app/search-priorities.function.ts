import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import {
  batchesToScore,
  changedSearchWork,
  jobScoresPrompt,
  saveJobScores as keepScores,
  scoringNeed,
  scoringWork,
  settlingRounds,
} from '../../job-applier/job-scores.js'
import { nextStep } from '../../job-applier/onboarding.js'
import { SearchPrioritiesSaved } from '../../job-applier/onboarding.schemas.js'
import { mainResumeText } from '../../job-applier/resume-reading.js'
import { mainResumeKey } from '../../job-applier/search-ideas.js'
import {
  readSearchPriorities as read,
  saveSearchPriorities as save,
} from '../../job-applier/search-priorities.js'
import {
  AnyScoresAnswer,
  JobScoresSaved,
  JobScoringStarted,
  SaveJobScoresInput,
  SaveSearchPrioritiesInput,
  SearchMark,
  SearchPriorities,
  SearchPrioritiesInput,
  StartJobScoresInput,
  StartJobScoringInput,
} from '../../job-applier/search-priorities.schemas.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { previewMode } from '../../lib/preview.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { automationRefusal } from '../../providers/settings.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

export const readSearchPriorities = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read what matters most to the person in a job: their ranking of location, role, experience fit, salary, industry and staying power, its weights (any sum, only their relation counts), and what they said about each. New jobs are scored with it. In the job list, `triage` on a job says how each factor scored and why, and `unknown` names the factors that the posting says nothing about.',
  auth: false,
  readonly: true,
  input: SearchPrioritiesInput,
  output: SearchPriorities,
  func: async ({ kysely }) => read(kysely),
})

export const saveSearchPriorities = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save what matters most to the person in a job. Do it in conversation, once their job search is saved. 1. Ask them in plain words to put these five in order, most important first: location, role, how well their experience fits, salary, industry. Say that ties are fine and that any of them may not matter at all. In the same exchange, ask only for what is missing to judge the ones they care about, such as the lowest salary and its currency, or industries they prefer or avoid. 2. Tell them the weights in one line, and what you noted, before you save. For five factors in order they are 33, 27, 20, 13 and 7 percent. In general, of n factors that count, the first gets n points, the next n - 1 and the last 1. Tied factors share the average, one that does not matter gets 0, and the points are brought to 100. `stayingPower` is a sixth factor: whether the role and the employer are likely to last, read from what the posting and the employer state. It counts for nothing until the person gives it a number or a place, so name it once as one they can add, and save their own view of what makes a role last in `preferences.stayingPower`. If they give numbers of their own instead, save those as `weights`, unchanged. 3. Call this only after their yes, with their ranking or their numbers. Never rank for them or fill in an order they did not give. Tell them that they can change it at any time by saying so. New jobs are then scored with these weights, and jobs already scored get their new total at once. If they do not want to rank anything, call this with only `skip: true`, so that no later conversation asks again.',
  auth: false,
  input: SaveSearchPrioritiesInput,
  output: SearchPrioritiesSaved,
  func: async ({ kysely, workflowService }, input, { rpc }) => {
    const saved = async () => ({
      ...(await read(kysely)),
      ...(await nextStep(kysely, jobApplierPaths(), workflowService)),
    })
    await save(kysely, input)
    if (!input.skip) await rpc.invoke('scoreAfterChanges')
    return saved()
  },
})

export const scoreAfterChanges = pikkuVoidFunc({
  description:
    'Score the open jobs again once the person has stopped changing what they look for. Many changes start one run.',
  auth: false,
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    if (!workflowService || previewMode() || automationRefusal()) return
    try {
      if (!(await scoringNeed(kysely)).needed) return
      const next = await nextRun({ kysely, workflowService }, changedSearchWork)
      if (next.start)
        await rpc.startWorkflow('scoreChangedSearch', {}, next.start).catch(async (error) => {
          if (!(await workflowService.getRun(next.runId))) throw error
        })
    } catch (error) {
      // What they changed is saved, and that is what they asked for.
      logger.warn('Jobs will be scored on the next check.', error)
    }
  },
})

export const readSearchMark = pikkuSessionlessFunc({
  description: 'Read a mark that is another one after each change of what the person looks for.',
  auth: false,
  readonly: true,
  input: SearchPrioritiesInput,
  output: SearchMark,
  func: async ({ kysely }) => ({
    mark: (await scoringNeed(kysely)).mark,
    rounds: settlingRounds,
  }),
})

export const startJobScoring = pikkuSessionlessFunc({
  description:
    'Start scoring new and changed jobs by what matters to the person. Without saved priorities it does nothing.',
  auth: false,
  input: StartJobScoringInput,
  output: JobScoringStarted,
  func: async ({ kysely, workflowService }, { again }, { rpc }) => {
    // Without an assistant nothing is put in a batch, so the next check finds the same jobs.
    if (!workflowService || previewMode() || automationRefusal()) return { started: 0 }
    let started = 0
    for (const batch of await batchesToScore(kysely)) {
      const next = await nextRun(
        { kysely, workflowService },
        { ...scoringWork(batch), again: again ? 'when-finished' : 'never' },
      )
      if (!next.start) continue
      try {
        await rpc.startWorkflow('scoreJobs', { batch }, next.start)
        started++
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
      }
    }
    return { started }
  },
})

// The steps of `job-scores.workflow.ts`. They carry the batch's ID and never a word of the résumé
// or a posting. Those are only in the task's prompt, which is deleted once the scores are saved.

export const startJobScoresTask = pikkuSessionlessFunc({
  description: 'Ask the assistant how well the jobs of one batch fit the person.',
  auth: false,
  input: StartJobScoresInput,
  output: StartedTextTask,
  func: async ({ kysely, content }, { batch, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const resume = (await mainResumeKey(kysely))
      ? (await mainResumeText({ kysely, content })).text.trim()
      : ''
    const question = await jobScoresPrompt(kysely, batch, resume || null)
    if (!question) throw new ConflictError('These jobs no longer wait for a score.')
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: question.prompt,
        schema: question.schema,
        effort: 'medium',
        tools: [],
        deadlineMs: 15 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveJobScores = pikkuSessionlessFunc({
  description: 'Keep how each job scored by factor, and its total by the person’s weights.',
  auth: false,
  input: SaveJobScoresInput,
  output: JobScoresSaved,
  func: async ({ kysely }, { batch, task }) =>
    keepScores(kysely, batch, await collectTask(kysely, task, AnyScoresAnswer)),
})
