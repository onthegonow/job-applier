import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { mainResumeText } from '../../job-applier/resume-reading.js'
import { ideasPrompt, mainResumeKey, saveIdeas } from '../../job-applier/search-ideas.js'
import {
  SaveSearchIdeasInput,
  SearchIdeas,
  SearchIdeasSaved,
  StartSearchIdeasInput,
} from '../../job-applier/search-ideas.schemas.js'
import { collectTask, startTask } from '../../providers/registry.js'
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
        prompt: ideasPrompt(await mainResumeText({ kysely, content })),
        schema: SearchIdeas,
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
    saved: await saveIdeas(kysely, fileKey, await collectTask(kysely, task, SearchIdeas)),
  }),
})
