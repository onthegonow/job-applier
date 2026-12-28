import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { leaveBrowser, savePart, startPart } from '../../job-applier/peer-capture.js'
import {
  PeerBrowserLeft,
  PeerPart,
  PeerPlan,
  PeerRun,
  PeerTaskAnswer,
  PeerTaskSaved,
  PeerTaskStarted,
  PeerWork,
} from '../../job-applier/peer-capture.schemas.js'

// The steps of `peer-study.workflow.ts`. The browser itself is taken with outreach's own step.

export const planPeerStudy = pikkuSessionlessFunc({
  description: 'List the parts of a study in the order they are read.',
  auth: false,
  output: PeerPlan,
  func: async () => ({ parts: PeerPart.options }),
})

export const startPeerTask = pikkuSessionlessFunc({
  description: 'Ask the assistant to read one part of a study on LinkedIn. Nobody is contacted.',
  auth: false,
  input: PeerWork,
  output: PeerTaskStarted,
  func: async ({ kysely, catalogSheets, backgroundBrowser }, data, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    return startPart({ kysely, catalogSheets, backgroundBrowser }, data, workflowStep)
  },
})

export const savePeerTask = pikkuSessionlessFunc({
  description: 'Keep what the assistant read for one part of a study.',
  auth: false,
  input: PeerTaskAnswer,
  output: PeerTaskSaved,
  func: async ({ kysely }, data) => savePart(kysely, data),
})

export const releasePeerBrowser = pikkuSessionlessFunc({
  description: 'Withdraw what a study still asks for and give the LinkedIn browser back.',
  auth: false,
  input: PeerRun,
  output: PeerBrowserLeft,
  func: async ({ kysely }, { studyId, runId }) => leaveBrowser(kysely, studyId, runId),
})
