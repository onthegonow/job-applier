import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc, type SingletonServices } from '#pikku/function'
import { assertOpen } from '../../job-applier/submission.js'
import { previewMode } from '../../lib/preview.js'
import { hasEnded, nextRun } from '../../lib/start-once.js'
import {
  editingRounds,
  jobsWithLines,
  lineMark,
  linesWork,
  saveApprovedLines as saveLines,
} from '../../learning/approved-lines.js'
import {
  hasUnsorted,
  saveSorted,
  SortAnswer,
  sortPrompt,
  takeInSent,
} from '../../learning/approved-messages.js'
import type { RuleFor } from '../../learning/learning-store.js'
import {
  Comparison,
  ComparisonJob,
  ComparisonSaved,
  ComparisonStarted,
  ComparisonView,
  LineRounds,
  LinesOfJob,
  LinesSaved,
  MessageSort,
  MessageSortAnswer,
  MessagesSorted,
  RuleEvidence,
  SaveComparisonInput,
  SavedRules,
  SaveLinesInput,
  SaveRulesInput,
  StartComparisonInput,
  StartRulesInput,
  SuggestedRules,
  SuggestRulesInput,
  SuggestRulesStatus,
} from '../../learning/learning.schemas.js'
import { saveComparison } from '../../learning/requirement-relations.js'
import {
  comparisonAnswer,
  comparisonPrompt,
  comparisonWork,
  openComparison,
  readComparison,
} from '../../learning/similar-requirements.js'
import {
  chooseEvidence,
  examplesNeeded,
  RuleAnswer,
  rulePrompt,
  ruleSubjects,
  saveSuggestions,
} from '../../learning/suggest-rules.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { automationRefusal, requireText } from '../../providers/settings.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

export const chooseRuleEvidence = pikkuSessionlessFunc({
  description:
    'Count the recorded decisions or approved messages a rule could rest on, and fix where they end.',
  auth: false,
  input: SuggestRulesInput,
  output: RuleEvidence,
  func: async ({ kysely }, about) => chooseEvidence(kysely, about),
})

export const startRuleTask = pikkuSessionlessFunc({
  description: 'Ask the assistant for rules, with a prompt built from what they could rest on.',
  auth: false,
  input: StartRulesInput,
  output: StartedTextTask,
  func: async ({ kysely }, { upTo, ...about }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    return startTask(kysely, {
      // The same on every attempt of this step, so a restart finds the task it started.
      taskId: workflowStep.invocationId,
      runId: workflowStep.runId,
      capability: 'text',
      prompt: await rulePrompt(kysely, about, upTo),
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
  output: SavedRules,
  func: async ({ kysely }, { taskId, provider, ...about }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const answer = await collectTask(kysely, { taskId, provider }, RuleAnswer)
    return saveSuggestions(kysely, { ...about, runId: workflowStep.runId }, answer)
  },
})

type Services = Pick<SingletonServices, 'kysely' | 'workflowService'>
const work = ({ resume, personGroup }: RuleFor) => ({
  workflow: 'suggestRules',
  key: 'rules:' + (resume ?? 'messages:' + personGroup),
})

async function statusOf({ kysely, workflowService }: Services, about: RuleFor, runId?: string) {
  const { ready, examples } = await chooseEvidence(kysely, about)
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
    examples,
    needed: examplesNeeded(about),
    suggested: result.data?.suggested ?? 0,
    refused: result.data?.refused ?? 0,
  }
}

export const startRuleSuggestions = pikkuSessionlessFunc({
  description:
    'Look for new rules in the recorded decisions or approved messages because the person asked.',
  tags: ['outbound'],
  auth: false,
  input: SuggestRulesInput,
  output: SuggestRulesStatus,
  func: async ({ kysely, workflowService }, about, { rpc }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const services = { kysely, workflowService }
    const now = await statusOf(services, about)
    if (!now.ready) return now
    const next = await nextRun(services, { ...work(about), again: 'when-finished' })
    if (next.start) {
      try {
        await rpc.startWorkflow('suggestRules', about, next.start)
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
      }
    }
    return statusOf(services, about, next.runId)
  },
})

// Runs at launch, once the lines of a job were kept and once messages were sorted, so what it reads
// has settled. What comes in during a run, or what a crash left out, is found by the next of these.
export const suggestRulesSoon = pikkuVoidFunc({
  description:
    'Look for new rules where finished résumés or approved messages have shown something new since the last look.',
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    try {
      if (!workflowService || previewMode() || automationRefusal()) return
      const services = { kysely, workflowService }
      for (const about of await ruleSubjects(kysely)) {
        const { ready, mark } = await chooseEvidence(kysely, about)
        if (!ready || !mark) continue
        const last = await nextRun(services, { ...work(about), again: 'never' })
        const run = last.start ? null : await workflowService.getRun(last.runId)
        if (run && !hasEnded(run.status)) continue
        if (SuggestedRules.safeParse(run?.output).data?.mark === mark) continue
        const next = await nextRun(services, { ...work(about), again: 'when-finished' })
        if (next.start)
          await rpc.startWorkflow('suggestRules', about, next.start).catch(async (error) => {
            if (!(await workflowService.getRun(next.runId))) throw error
          })
      }
    } catch (error) {
      logger.warn('New rules are looked for after the next résumé or message.', error)
    }
  },
})

export const readRuleSuggestions = pikkuSessionlessFunc({
  description: 'Say how far the last look for new rules got.',
  auth: false,
  input: SuggestRulesInput,
  output: SuggestRulesStatus,
  func: async ({ kysely, workflowService }, about) => {
    if (!workflowService) return statusOf({ kysely, workflowService }, about)
    const services = { kysely, workflowService }
    const last = await nextRun(services, { ...work(about), again: 'never' })
    return statusOf(services, about, last.runId)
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
  func: async ({ kysely, catalogSheets }, { jobId, mark }, { rpc }) => {
    const now = await lineMark(kysely, jobId)
    if (now.mark !== mark) return { ...now, saved: false }
    await saveLines({ kysely, catalogSheets }, jobId)
    await rpc.invoke('suggestRulesSoon')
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

// The steps of `sortApprovedMessages`.
export const startMessageSort = pikkuSessionlessFunc({
  description: 'Ask the assistant to sort the approved messages that are not sorted yet.',
  auth: false,
  output: MessageSort,
  func: async ({ kysely }, _data, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const prompt = await sortPrompt(kysely)
    if (!prompt) return { task: null }
    const task = await startTask(kysely, {
      // The same on every attempt of this step, so a restart finds the task it started.
      taskId: workflowStep.invocationId,
      runId: workflowStep.runId,
      capability: 'text',
      prompt,
      schema: SortAnswer,
      effort: 'medium',
      tools: [],
      deadlineMs: 10 * 60_000,
      signal: new AbortController().signal,
    })
    return { task }
  },
})

export const saveMessageSort = pikkuSessionlessFunc({
  description: 'Keep the kind of person and of role that the assistant gave each message.',
  auth: false,
  input: MessageSortAnswer,
  output: MessagesSorted,
  func: async ({ kysely }, { task }, { rpc }) => {
    const saved = await saveSorted(kysely, await collectTask(kysely, task, SortAnswer))
    // Drafts wait while messages have to be sorted again.
    await rpc.invoke('draftOutreachSoon')
    await rpc.invoke('suggestRulesSoon')
    return saved
  },
})

// Runs at launch, after each look at LinkedIn and after each note that is taken in. What a crash
// left unsorted is found again by the next of these.
export const sortMessagesSoon = pikkuVoidFunc({
  description:
    'Take in the messages that went out, and have those sorted that the assistant has not sorted yet.',
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    try {
      await takeInSent(kysely)
      if (!workflowService || automationRefusal() || !(await hasUnsorted(kysely))) return
      const work = { workflow: 'sortApprovedMessages', key: 'all', again: 'when-finished' } as const
      const next = await nextRun({ kysely, workflowService }, work)
      if (next.start)
        await rpc.startWorkflow('sortApprovedMessages', {}, next.start).catch(async (error) => {
          if (!(await workflowService.getRun(next.runId))) throw error
        })
    } catch (error) {
      logger.warn('Approved messages are sorted after the next look at LinkedIn.', error)
    }
  },
})

export const startRequirementComparison = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Have the assistant decide which requirements of one job are the same as, or overlap with, requirements that approved résumé lines and letter sentences were matched to before. That is what the table “Requirement responses” and the next résumé and letter use. It compares only what was not compared yet, so `started` is false when nothing is left or it is at work. It also starts by itself: before a document is written, after the requirements were read, and for a few jobs at a time every ten minutes. Then call readRequirementComparison until its state is `done` or `failed`.',
  tags: ['outbound'],
  auth: false,
  input: ComparisonJob,
  output: ComparisonStarted,
  func: async ({ kysely, catalogSheets, workflowService }, { jobId }, { rpc }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const services = { kysely, catalogSheets, workflowService }
    const now = await readComparison(services, jobId)
    if (now.state === 'done' || now.state === 'working') return { started: false, comparison: now }
    await assertOpen(kysely, jobId)
    requireText()
    const next = await nextRun(services, { ...comparisonWork(jobId), again: 'when-finished' })
    let started = !!next.start
    if (next.start)
      try {
        await rpc.startWorkflow('compareRequirements', { jobId }, next.start)
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
        started = false
      }
    return { started, comparison: await readComparison(services, jobId) }
  },
})

export const readRequirementComparison = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Say where the comparison of a job’s requirements with earlier ones is: `none` has something to compare that nobody asked about yet, `working` waits for the assistant, `done` has nothing left, and `failed` says why in `problem`. `open` counts the requirements that still have to be compared. startRequirementComparison starts it, also again after it failed.',
  auth: false,
  readonly: true,
  input: ComparisonJob,
  output: ComparisonView,
  func: async ({ kysely, catalogSheets, workflowService }, { jobId }) =>
    readComparison({ kysely, catalogSheets, workflowService }, jobId),
})

export const askForComparison = pikkuSessionlessFunc({
  description:
    'Have a job’s requirements compared with earlier ones when something is left to compare, and say where it is.',
  auth: false,
  input: ComparisonJob,
  output: ComparisonView,
  func: async ({ kysely, catalogSheets, workflowService, logger }, { jobId }, { rpc }) => {
    const now = await readComparison({ kysely, catalogSheets, workflowService }, jobId)
    if (now.state === 'done' || now.state === 'working') return now
    if (previewMode() || automationRefusal()) return now
    try {
      return (await rpc.invoke('startRequirementComparison', { jobId })).comparison
    } catch (error) {
      logger.warn('The requirements of a job were not compared.', error as Error)
      return now
    }
  },
})

// The steps of `compareRequirements`. The first fixes what one call is about, so that the answer is
// checked against exactly what was asked, whatever is approved meanwhile.

export const chooseComparison = pikkuSessionlessFunc({
  description: 'Find the requirements of a job that were not compared with every earlier one yet.',
  auth: false,
  input: ComparisonJob,
  output: Comparison,
  func: async ({ kysely, catalogSheets }, { jobId }) =>
    openComparison({ kysely, catalogSheets }, jobId),
})

export const startComparisonTask = pikkuSessionlessFunc({
  description: 'Ask the assistant which of these requirements are the same or overlap.',
  auth: false,
  input: StartComparisonInput,
  output: StartedTextTask,
  func: async ({ kysely }, { question, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: comparisonPrompt(question),
        schema: comparisonAnswer(question),
        effort: 'medium',
        tools: [],
        deadlineMs: 15 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveRequirementComparison = pikkuSessionlessFunc({
  description: 'Check the answer against what was asked, then save which requirements match.',
  auth: false,
  input: SaveComparisonInput,
  output: ComparisonSaved,
  func: async ({ kysely }, { question, task }) => {
    const answer = await collectTask(kysely, task, comparisonAnswer(question))
    return { found: await saveComparison(kysely, task.taskId, question, answer) }
  },
})
