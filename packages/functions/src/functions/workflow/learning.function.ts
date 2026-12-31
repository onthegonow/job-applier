import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc, type SingletonServices } from '#pikku/function'
import { hasEnded, nextRun } from '../../lib/start-once.js'
import {
  editingRounds,
  jobsWithLines,
  lineMark,
  linesWork,
  saveApprovedLines as saveLines,
} from '../../learning/approved-lines.js'
import type { ResumeId } from '../../learning/learning-store.js'
import {
  LineRounds,
  LinesOfJob,
  LinesSaved,
  RuleEvidence,
  SaveLinesInput,
  SaveRulesInput,
  StartRulesInput,
  SuggestedRules,
  SuggestRulesInput,
  SuggestRulesStatus,
} from '../../learning/learning.schemas.js'
import {
  chooseEvidence,
  jobsNeeded,
  RuleAnswer,
  rulePrompt,
  saveSuggestions,
} from '../../learning/suggest-rules.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

export const chooseRuleEvidence = pikkuSessionlessFunc({
  description: 'Count the recorded decisions a rule could rest on, and fix where they end.',
  auth: false,
  input: SuggestRulesInput,
  output: RuleEvidence,
  func: async ({ kysely }, { resume }) => chooseEvidence(kysely, resume),
})

export const startRuleTask = pikkuSessionlessFunc({
  description: 'Ask the assistant for rules, with a prompt built from the recorded decisions.',
  auth: false,
  input: StartRulesInput,
  output: StartedTextTask,
  func: async ({ kysely }, { resume, upTo }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    return startTask(kysely, {
      // The same on every attempt of this step, so a restart finds the task it started.
      taskId: workflowStep.invocationId,
      runId: workflowStep.runId,
      capability: 'text',
      prompt: await rulePrompt(kysely, resume, upTo),
      schema: RuleAnswer,
      effort: 'medium',
      tools: [],
      deadlineMs: 10 * 60_000,
      signal: new AbortController().signal,
    })
  },
})

export const saveRuleSuggestions = pikkuSessionlessFunc({
  description: 'Check the proposed rules and store the good ones, switched off.',
  auth: false,
  input: SaveRulesInput,
  output: SuggestedRules,
  func: async ({ kysely }, { taskId, provider, resume, upTo }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const answer = await collectTask(kysely, { taskId, provider }, RuleAnswer)
    return saveSuggestions(kysely, { resume, upTo, runId: workflowStep.runId }, answer)
  },
})

type Services = Pick<SingletonServices, 'kysely' | 'workflowService'>
const work = (resume: ResumeId) => ({ workflow: 'suggestRules', key: 'rules:' + resume })

async function statusOf({ kysely, workflowService }: Services, resume: ResumeId, runId?: string) {
  const { ready, jobs } = await chooseEvidence(kysely, resume)
  const run = runId ? await workflowService?.getRun(runId) : undefined
  const result = SuggestedRules.safeParse(run?.output)
  const ended = run && ['failed', 'cancelled'].includes(run.status)
  return {
    state: !run
      ? ('none' as const)
      : result.success
        ? ('done' as const)
        : ended
          ? ('failed' as const)
          : ('running' as const),
    ready,
    jobs,
    needed: jobsNeeded,
    suggested: result.data?.suggested ?? 0,
    refused: result.data?.refused ?? 0,
  }
}

export const startRuleSuggestions = pikkuSessionlessFunc({
  description: 'Look for new rules in the recorded decisions because the person asked.',
  tags: ['outbound'],
  auth: false,
  input: SuggestRulesInput,
  output: SuggestRulesStatus,
  func: async ({ kysely, workflowService }, { resume }, { rpc }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const services = { kysely, workflowService }
    const now = await statusOf(services, resume)
    if (!now.ready) return now
    const next = await nextRun(services, { ...work(resume), again: 'when-finished' })
    if (next.start) {
      try {
        await rpc.startWorkflow('suggestRules', { resume }, next.start)
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
      }
    }
    return statusOf(services, resume, next.runId)
  },
})

export const readRuleSuggestions = pikkuSessionlessFunc({
  description: 'Say how far the last look for new rules got.',
  auth: false,
  input: SuggestRulesInput,
  output: SuggestRulesStatus,
  func: async ({ kysely, workflowService }, { resume }) => {
    if (!workflowService) return statusOf({ kysely, workflowService }, resume)
    const services = { kysely, workflowService }
    const last = await nextRun(services, { ...work(resume), again: 'never' })
    return statusOf(services, resume, last.runId)
  },
})

export const readLineMark = pikkuSessionlessFunc({
  description:
    'Read a mark that is another one after each decision, edit or check of a résumé or letter.',
  auth: false,
  readonly: true,
  input: LinesOfJob,
  output: LineRounds,
  func: async ({ kysely }, { jobId }) => ({
    ...(await lineMark(kysely, jobId)),
    rounds: editingRounds,
  }),
})

export const saveApprovedLines = pikkuSessionlessFunc({
  description:
    'Save which requirements the approved lines of a job’s résumé and letter meet, unless one was edited since.',
  auth: false,
  input: SaveLinesInput,
  output: LinesSaved,
  func: async ({ kysely, catalogSheets }, { jobId, mark }) => {
    const now = await lineMark(kysely, jobId)
    if (now.mark !== mark) return { ...now, saved: false }
    await saveLines({ kysely, catalogSheets }, jobId)
    return { mark, saved: true }
  },
})

export const keepLinesSoon = pikkuSessionlessFunc({
  description:
    'Keep the approved lines of a job’s résumé and letter once the person has stopped editing. Many changes start one run.',
  auth: false,
  input: LinesOfJob,
  func: async ({ kysely, workflowService, logger }, { jobId }, { rpc }) => {
    if (!workflowService) return
    try {
      const work = { ...linesWork(jobId), again: 'when-finished' as const }
      const next = await nextRun({ kysely, workflowService }, work)
      if (next.start)
        await rpc.startWorkflow('keepApprovedLines', { jobId }, next.start).catch(async (error) => {
          if (!(await workflowService.getRun(next.runId))) throw error
        })
    } catch (error) {
      // The edit or the check itself is saved.
      logger.warn('Approved lines are kept after the next edit.', error)
    }
  },
})

// Runs at launch: for what the person approved before the app kept it, and for what a crash or a
// change that starts no run, such as a receipt by email, left out.
export const fillApprovedLines = pikkuVoidFunc({
  description:
    'Keep the approved lines of every job whose last run does not cover its documents as they are.',
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    if (!workflowService) return
    for (const jobId of await jobsWithLines(kysely))
      try {
        const work = { ...linesWork(jobId), again: 'never' as const }
        const next = await nextRun({ kysely, workflowService }, work)
        const run = next.start ? null : await workflowService.getRun(next.runId)
        if (run && !hasEnded(run.status)) continue
        const last = LinesSaved.safeParse(run?.output).data
        const { mark } = await lineMark(kysely, jobId)
        if (!last?.saved || last.mark !== mark) await rpc.invoke('keepLinesSoon', { jobId })
      } catch (error) {
        logger.warn('Approved lines of a job are kept at the next launch.', error)
      }
  },
})
