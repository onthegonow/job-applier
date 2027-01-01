import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import {
  AskWhoHires,
  JobsToRead,
  ReadingInput,
  WhoHiresAnswered,
  WhoHiresAsked,
  WhoHiresInput,
  WhoHiresRead,
  WhoHiresSaved,
} from '../../employers/employers.schemas.js'
import { saveWhoHires } from '../../employers/posted-for.js'
import {
  jobsToRead,
  saveWhoHiresRead as saveRead,
  WhoHires,
  whoHiresPrompt,
} from '../../employers/read-posted-for.js'
import { previewMode } from '../../lib/preview.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { automationRefusal } from '../../providers/settings.js'

export const sayWhoHires = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Keep what the person says about who a job is really with. `hires` is "company" when the company on the posting hires for itself, "named" when it only posted the job for the client named in `client`, and "unnamed" when that client is not known, with a few words for it in `client` if there are any, such as "an AI lab". It wins over what was read from the posting. Only say what the person told you, and never guess a client.',
  auth: false,
  input: WhoHiresInput,
  output: WhoHiresSaved,
  func: async ({ kysely }, data, { rpc }) => {
    const postedFor = await saveWhoHires(kysely, data)
    // Drafts and scores that are about the other employer are made again.
    await rpc.invoke('draftOutreachSoon')
    await rpc.invoke('scoreAfterChanges')
    return { postedFor }
  },
})

export const readWhoHiresSoon = pikkuVoidFunc({
  description: 'Have each saved posting read once for whether its company hires for itself.',
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    try {
      if (!workflowService || previewMode() || automationRefusal()) return
      if (!(await jobsToRead(kysely)).length) return
      const next = await nextRun(
        { kysely, workflowService },
        { workflow: 'readWhoHires', key: 'postings', again: 'when-finished' },
      )
      if (next.start)
        await rpc.startWorkflow('readWhoHires', {}, next.start).catch(async (error) => {
          if (!(await workflowService.getRun(next.runId))) throw error
        })
    } catch (error) {
      logger.warn('Postings are read for who hires at the next schedule.', error as Error)
    }
  },
})

// The steps of `employers.workflow.ts`. They carry IDs and never a word of a posting. Those are
// only in the task's prompt, which is deleted once the answer is saved.
export const chooseJobsToRead = pikkuSessionlessFunc({
  description: 'Choose the next jobs whose posting was not read for who hires.',
  auth: false,
  input: ReadingInput,
  output: JobsToRead,
  func: async ({ kysely }) => ({ jobIds: await jobsToRead(kysely) }),
})
export const askWhoHires = pikkuSessionlessFunc({
  description: 'Ask whether the companies of a few postings hire for themselves.',
  auth: false,
  input: AskWhoHires,
  output: WhoHiresAsked,
  func: async ({ kysely }, { jobIds, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const task = await startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: await whoHiresPrompt(kysely, jobIds),
        schema: WhoHires,
        effort: 'medium',
        tools: [],
        deadlineMs: 15 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
    return { task }
  },
})
export const saveWhoHiresRead = pikkuSessionlessFunc({
  description: 'Keep that a company only posted a job, with the words of the posting that say so.',
  auth: false,
  input: WhoHiresAnswered,
  output: WhoHiresRead,
  func: async ({ kysely }, { jobIds, task }, { rpc }) => {
    const { read, changed } = await saveRead(
      kysely,
      jobIds,
      await collectTask(kysely, task, WhoHires),
    )
    if (changed) {
      await rpc.invoke('draftOutreachSoon')
      // Nobody is typing, so nothing has to settle first.
      await rpc.invoke('startJobScoring', {})
    }
    return { read }
  },
})
