import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import {
  AfterCheck,
  AssignedTurn,
  ClosedJob,
  CodexStatus,
  PersonReady,
  StartedTurn,
  TurnClaim,
  TurnFailure,
  TurnProgress,
  TurnRequest,
  TurnState,
  TurnTicket,
} from '../../job-applier/codex.schemas.js'
import { fillWork } from '../../job-applier/answer-fill.js'
import { sentence } from '../../job-applier/action-words.js'
import { nextRun } from '../../lib/start-once.js'
import {
  afterCheck,
  archiveClosed,
  dropTask,
  requestProvider,
  resultSaved,
  saveTurn,
  startTurn,
  turnDone,
  turnMoves,
} from '../../job-applier/codex-actions.js'
import {
  claim,
  lookup,
  personReady,
  recoverAssessments,
  requestRun,
  settle,
  status,
  unfinished,
  type Store,
  type Ticket,
} from '../../job-applier/codex-queue.js'

type Outcome = {
  requestId: string
  jobId: string
  kind: string
  state: string
  attempts: number
  updatedAt: number
}

// The key makes a second report of the same outcome add nothing.
async function recordOutcome(db: Store, row: Outcome) {
  if (!['done', 'blocked', 'cancelled'].includes(row.state)) return
  await db
    .insertInto('jobApplierEvents')
    .values({
      eventKey: ['codex', row.requestId, row.state, row.attempts].join(':'),
      jobId: row.jobId,
      kind: row.kind,
      summary: row.kind + ' · ' + row.state,
      occurredAt: row.updatedAt,
    })
    .onConflict((c) => c.column('eventKey').doNothing())
    .execute()
}

export const claimAssistantTurn = pikkuSessionlessFunc({
  description:
    'Take this request’s turn: one browser request for each job, one review for each document.',
  input: TurnRequest,
  output: TurnClaim,
  func: async ({ kysely, workflowService }, ticket, { workflowStep }) => {
    const { runId } = workflowStep!
    const saved = await resultSaved(kysely, ticket)
    return claim(kysely, workflowService!, ticket, runId, saved)
  },
})
export const chooseTurnAssistant = pikkuSessionlessFunc({
  description: 'Record which assistant has this request. It stays there to the end.',
  input: TurnTicket,
  output: AssignedTurn,
  func: async ({ kysely }, turn) => ({
    ...turn,
    provider: await requestProvider(kysely, turn),
    once: (await lookup(kysely, turn))?.kind === 'fill',
  }),
})
export const startAssistantTurn = pikkuSessionlessFunc({
  description: 'Give a request to its assistant as one task. Form entry is never begun twice.',
  input: AssignedTurn,
  output: StartedTurn,
  func: async ({ kysely, catalogSheets, backgroundBrowser }, turn, { workflowStep }) =>
    startTurn({ kysely, catalogSheets, backgroundBrowser }, turn, workflowStep!.runId),
})
export const checkAssistantTurn = pikkuSessionlessFunc({
  description: 'Say whether a request is answered, failed or cancelled.',
  input: StartedTurn,
  output: TurnProgress,
  func: async ({ kysely }, turn) => ({
    done: await turnDone(kysely, turn),
    moves: await turnMoves(kysely, turn),
  }),
})
export const lookForHumanCheck = pikkuSessionlessFunc({
  description:
    'Say whether a form that was not read or filled in now goes on in the person’s own browser, or waits for them there.',
  input: StartedTurn,
  output: AfterCheck,
  func: async ({ kysely, catalogSheets }, turn, { workflowStep }) => {
    const after = await afterCheck({ kysely, catalogSheets }, turn)
    if (after.next === 'wait') await tellWaiting(kysely, turn, workflowStep!.runId)
    return after
  },
})
/** Tells the main thread once for each reason. The page and the tray read the request itself. */
async function tellWaiting(db: Store, turn: Ticket, runId: string) {
  const { waitsFor } = (await lookup(db, turn))!
  if (!waitsFor) return
  await db
    .insertInto('jobApplierEvents')
    .values({
      eventKey: ['human-check', turn.requestId, waitsFor, runId].join(':'),
      jobId: turn.jobId,
      kind: 'browserFallback',
      occurredAt: Date.now(),
      summary: sentence({ kind: waitsFor === 'browser' ? 'openBrowser' : 'checkInBrowser' }),
    })
    .onConflict((c) => c.column('eventKey').doNothing())
    .execute()
}
export const checkPersonReady = pikkuSessionlessFunc({
  description: 'Say whether the person did their part in their own browser and it is free.',
  input: StartedTurn,
  output: PersonReady,
  func: async ({ kysely }, turn, { workflowStep }) => ({
    ready: await personReady(kysely, turn, workflowStep!.runId),
  }),
})
export const archiveClosedJob = pikkuSessionlessFunc({
  description:
    'Archive the job when its application page, in the person’s own browser, says that it is closed.',
  input: StartedTurn,
  output: ClosedJob,
  func: async ({ kysely, catalogSheets }, turn) => ({
    archived: await archiveClosed({ kysely, catalogSheets }, turn),
  }),
})
export const saveAssistantTurn = pikkuSessionlessFunc({
  description: 'Check an answer against the saved records, save it and finish the request.',
  input: StartedTurn,
  output: TurnState,
  func: async ({ kysely, catalogSheets }, turn, { rpc }) => {
    const { state } = TurnState.parse({ state: await saveTurn({ kysely, catalogSheets }, turn) })
    if ((await lookup(kysely, turn))?.kind === 'review')
      await rpc.invoke('keepLinesSoon', { jobId: turn.jobId })
    return { state }
  },
})
export const fillCapturedForm = pikkuSessionlessFunc({
  description: 'Start filling a form with earlier answers once its questions were captured.',
  input: TurnRequest,
  func: async ({ kysely, workflowService, logger }, ticket, { rpc }) => {
    if (!workflowService || (await lookup(kysely, ticket))?.kind !== 'capture') return
    const { jobId, requestId } = ticket
    const next = await nextRun({ kysely, workflowService }, fillWork(jobId, requestId))
    if (!next.start) return
    try {
      await rpc.startWorkflow('fillSavedAnswers', { jobId }, next.start)
    } catch (error) {
      // The capture is saved, and that is what was asked for. The page can start this again.
      if (!(await workflowService.getRun(next.runId)))
        logger.warn('Saved answers were not compared with a new form.', error)
    }
  },
})
export const settleAssistantTurn = pikkuSessionlessFunc({
  description: 'Decide what a failed turn leaves: blocked, cancelled or already saved.',
  input: TurnFailure,
  output: TurnState,
  func: async ({ kysely }, { message, ...turn }) => {
    const reason = /^[a-z_]{1,20}$/i.test(message) ? message : 'review'
    await dropTask(kysely, turn)
    const saved = await resultSaved(kysely, turn)
    return TurnState.parse({ state: await settle(kysely, turn, { saved, reason }) })
  },
})
export const getCodexStatus = pikkuSessionlessFunc({
  description: 'Read the state of this exact Job Applier request and its local thread link.',
  auth: false,
  readonly: true,
  input: TurnRequest,
  output: CodexStatus,
  func: async ({ kysely }, data) => status(kysely, data),
})
// Runs saved before the update still name this step, so it must stay callable. The schedule
// below uses it for the same purpose.
export const runCodexTurn = pikkuSessionlessFunc({
  description: 'Start the current workflow for a saved request, unless one has it.',
  input: TurnRequest,
  output: TurnState,
  func: async ({ kysely, workflowService }, ticket, { rpc }) => {
    const { state } = await status(kysely, ticket)
    if (state === 'queued' || state === 'running') {
      const { runId, start } = await nextRun({ kysely, workflowService }, requestRun(ticket))
      try {
        if (start) await rpc.startWorkflow('dispatchCodex', ticket, start)
      } catch (error) {
        if (!(await workflowService?.getRun(runId))) throw error
      }
    }
    return { state }
  },
})
export const startSavedRequests = pikkuVoidFunc({
  description: 'Start a workflow for each saved request that has no live run.',
  func: async ({ kysely, logger }, _data, { rpc }) => {
    await recoverAssessments(kysely)
    for (const ticket of await unfinished(kysely))
      try {
        await rpc.invoke('runCodexTurn', ticket)
      } catch {
        logger.warn('A saved request did not start. The next check tries again.')
      }
  },
})

export const publishCodexOutcome = pikkuSessionlessFunc({
  description: 'Publish a durable outcome once, independently of running the browser turn.',
  input: TurnRequest,
  output: TurnState,
  func: async ({ kysely }, ticket) => {
    const row = await lookup(kysely, ticket)
    const { state } = await status(kysely, ticket)
    // A job that was archived as closed has its own notice.
    const closed = state === 'cancelled' && row?.reason === 'closed'
    if (row && !closed) await recordOutcome(kysely, { ...row, state })
    return { state }
  },
})
