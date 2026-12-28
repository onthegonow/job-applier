import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc, type SingletonServices } from '#pikku/function'
import { nextRun } from '../../lib/start-once.js'
import type { ResumeId } from '../../learning/learning-store.js'
import {
  RuleEvidence,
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
