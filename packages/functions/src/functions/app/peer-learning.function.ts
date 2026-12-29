import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  commentsPrompt,
  lookAtPicks,
  PeerAnswer,
  peerPrompt,
  PeerCommentsAnswer,
  PeerCommentsWanted,
  PeerPicks,
  saveCommented,
  saveLearned,
  SavePeerCommentsInput,
  SavePeerLearningInput,
  StartPeerTaskInput,
} from '../../job-applier/peer-learning.js'
import { findStudy, uncommented } from '../../job-applier/peer-study.js'
import { PeerStudyKept, StudyKey } from '../../job-applier/peer-study.schemas.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

// The steps of `peer-comments.workflow.ts` and `peer-learning.workflow.ts`. The profiles and the résumé are only in the task's
// prompt, which is deleted once the suggestions are saved.
const stepOnly = 'This runs only as a workflow step'

export const openPeerComments = pikkuSessionlessFunc({
  description: 'Count the examples that the assistant has not commented on.',
  auth: false,
  input: StudyKey,
  output: PeerCommentsWanted,
  func: async ({ kysely }, { studyId }) => ({
    kept: !!(await findStudy(kysely, studyId)),
    open: (await uncommented(kysely, studyId)).length,
  }),
})

export const startPeerCommentsTask = pikkuSessionlessFunc({
  description: 'Ask the assistant which examples are good ones for this person, and why.',
  auth: false,
  input: StartPeerTaskInput,
  output: StartedTextTask,
  func: async ({ kysely, content }, { studyId, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    return startTask(
      kysely,
      {
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: await commentsPrompt({ kysely, content }, studyId),
        schema: PeerCommentsAnswer,
        effort: 'medium',
        tools: [],
        deadlineMs: 20 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const savePeerComments = pikkuSessionlessFunc({
  description: 'Keep the assistant’s picks and comments beside the person’s own votes.',
  auth: false,
  input: SavePeerCommentsInput,
  output: PeerStudyKept,
  func: async ({ kysely }, { studyId, task }) =>
    saveCommented({ kysely }, studyId, await collectTask(kysely, task, PeerCommentsAnswer)),
})

export const openPeerPicks = pikkuSessionlessFunc({
  description: 'Count the examples to learn from, and say whether there is something to compare.',
  auth: false,
  input: StudyKey,
  output: PeerPicks,
  func: async ({ kysely, content }, { studyId }) => lookAtPicks({ kysely, content }, studyId),
})

export const startPeerLearningTask = pikkuSessionlessFunc({
  description: 'Ask the assistant to compare the picked examples with the person’s own profile.',
  auth: false,
  input: StartPeerTaskInput,
  output: StartedTextTask,
  func: async ({ kysely, content }, { studyId, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: await peerPrompt({ kysely, content }, studyId),
        schema: PeerAnswer,
        effort: 'high',
        tools: [],
        deadlineMs: 20 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const savePeerLearning = pikkuSessionlessFunc({
  description: 'Check what the examples suggest and keep the good ones. Nothing is switched on.',
  auth: false,
  input: SavePeerLearningInput,
  output: PeerStudyKept,
  func: async ({ kysely, content }, { studyId, picks, mark, task }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    const answer = await collectTask(kysely, task, PeerAnswer)
    return saveLearned(
      { kysely, content },
      { studyId, picks, mark, runId: workflowStep.runId },
      answer,
    )
  },
})
