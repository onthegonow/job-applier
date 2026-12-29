import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { mainResumeText } from '../../job-applier/resume-reading.js'
import {
  dropIdeas,
  ideasPrompt,
  ideasWork,
  mainResumeKey,
  outdatedIdeas,
  saveIdeas,
} from '../../job-applier/search-ideas.js'
import {
  SaveSearchIdeasInput,
  SearchIdeasAnswer,
  SearchIdeasSaved,
  StartSearchIdeasInput,
} from '../../job-applier/search-ideas.schemas.js'
import { readAllTargets } from '../../job-applier/search-targets.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { automationRefusal } from '../../providers/settings.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

// The steps of `search-ideas.workflow.ts`. The résumé is only in the task's prompt, which is
// deleted once the ideas are saved.

export const startSearchIdeasTask = pikkuSessionlessFunc({
  description: 'Ask the assistant what the main résumé suggests to search for.',
  auth: false,
  input: StartSearchIdeasInput,
  output: StartedTextTask,
  func: async ({ kysely, content }, { fileKey, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    if ((await mainResumeKey(kysely)) !== fileKey)
      throw new ConflictError('The résumé was replaced.')
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: ideasPrompt(
          await mainResumeText({ kysely, content }),
          (await readAllTargets(kysely)).roles.flatMap(({ titles }) => titles),
        ),
        schema: SearchIdeasAnswer,
        effort: 'medium',
        tools: [],
        deadlineMs: 10 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveSearchIdeas = pikkuSessionlessFunc({
  description: 'Keep what the résumé suggests to search for, until the person decides.',
  auth: false,
  input: SaveSearchIdeasInput,
  output: SearchIdeasSaved,
  func: async ({ kysely }, { fileKey, task }) => ({
    saved: await saveIdeas(kysely, fileKey, await collectTask(kysely, task, SearchIdeasAnswer)),
  }),
})

export const renewSearchIdeas = pikkuVoidFunc({
  description: 'Read the résumé once more when its suggestions are from before titles had levels.',
  func: async ({ kysely, workflowService }, _data, { rpc }) => {
    const old = await outdatedIdeas(kysely)
    // Without an assistant they stay, so that a later launch asks for them.
    if (!old || !workflowService || automationRefusal()) return
    const { fileKey } = old
    const work = { ...ideasWork(fileKey), again: 'when-finished' as const }
    const next = await nextRun({ kysely, workflowService }, work)
    if (next.start)
      try {
        await rpc.startWorkflow('suggestSearch', { fileKey }, next.start)
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
      }
    await dropIdeas(kysely, old)
  },
})
