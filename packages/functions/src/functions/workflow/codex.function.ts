import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import {
  CodexStatus,
  TurnClaim,
  TurnFailure,
  TurnReceipt,
  TurnRequest,
  TurnResult,
  TurnState,
  TurnTicket,
} from '../../job-applier/codex.schemas.js'
import { nextRun } from '../../lib/start-once.js'
import { askAssistant, resultSaved, saveTurnResult } from '../../job-applier/codex-actions.js'
import {
  claim,
  lookup,
  requestRun,
  settle,
  status,
  unfinished,
  type Store,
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
  description: 'Take the job’s single assistant turn for this run, or say it must wait.',
  input: TurnRequest,
  output: TurnClaim,
  func: async ({ kysely, workflowService }, ticket, { workflowStep }) =>
    claim(kysely, workflowService!, ticket, workflowStep!.runId, await resultSaved(kysely, ticket)),
})
export const askAssistantOnce = pikkuSessionlessFunc({
  description: 'Run one assistant turn and check its answer. A turn is never repeated.',
  input: TurnTicket,
  output: TurnReceipt,
  func: async ({ kysely, catalogSheets }, turn) => askAssistant(kysely, catalogSheets, turn),
})
export const saveAssistantResult = pikkuSessionlessFunc({
  description: 'Record a checked result in the tracker or archive and finish the request.',
  input: TurnResult,
  output: TurnState,
  func: async ({ kysely, catalogSheets }, { receipt, ...turn }) =>
    TurnState.parse({ state: await saveTurnResult(kysely, catalogSheets, turn, receipt) }),
})
export const settleAssistantTurn = pikkuSessionlessFunc({
  description: 'Decide what a failed turn leaves: blocked, cancelled or already saved.',
  input: TurnFailure,
  output: TurnState,
  func: async ({ kysely }, { message, ...turn }) => {
    const reason = /^[a-z]{1,20}$/i.test(message) ? message : 'review'
    const saved = await resultSaved(kysely, turn)
    return TurnState.parse({ state: await settle(kysely, turn, { saved, reason }) })
  },
})
// Runs saved before the update still name this step. It hands them to the current workflow.
export const runCodexTurn = pikkuSessionlessFunc({
  description: 'Hand a request from an earlier version to the current workflow.',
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
export const getCodexStatus = pikkuSessionlessFunc({
  description: 'Read the state of this exact Job Applier request and its local thread link.',
  auth: false,
  readonly: true,
  input: TurnRequest,
  output: CodexStatus,
  func: async ({ kysely }, data) => status(kysely, data),
})
export const startSavedRequests = pikkuVoidFunc({
  description: 'Start a workflow for each saved request that has no live run.',
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    for (const ticket of await unfinished(kysely))
      try {
        const { start } = await nextRun({ kysely, workflowService }, requestRun(ticket))
        if (start) await rpc.startWorkflow('dispatchCodex', ticket, start)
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
    if (row) await recordOutcome(kysely, { ...row, state })
    return { state }
  },
})
