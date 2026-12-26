import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { CodexResult, CodexStatus, CodexTicket } from '../../job-applier/codex.schemas.js'
import { executeCodex } from '../../job-applier/codex-actions.js'
import { lookup, recoverRuns, status } from '../../job-applier/codex-queue.js'

export const runCodexTurn = pikkuSessionlessFunc({
  description:
    'Claim a single saved action, run the local per-job Codex thread and validate its result.',
  input: CodexTicket,
  output: CodexResult,
  func: async ({ kysely, catalogSheets }, data) => executeCodex(kysely, catalogSheets, data),
})
export const getCodexStatus = pikkuSessionlessFunc({
  description: 'Read the state of this exact Job Applier request and its local thread link.',
  auth: false,
  readonly: true,
  input: CodexTicket,
  output: CodexStatus,
  func: async ({ kysely }, data) => status(kysely, data),
})
export const recoverCodexTurns = pikkuVoidFunc({
  description: 'Recover queued or interrupted turns without replaying form entry.',
  func: async ({ kysely }, _data, { rpc }) => {
    for (const ticket of await recoverRuns(kysely)) await rpc.startWorkflow('dispatchCodex', ticket)
  },
})

export const publishCodexOutcome = pikkuSessionlessFunc({
  description: 'Publish a durable outcome once, independently of running the browser turn.',
  input: CodexTicket,
  output: CodexResult,
  func: async ({ kysely }, ticket) => {
    const row = await lookup(kysely, ticket)
    const { state } = await status(kysely, ticket)
    if (row && ['done', 'blocked', 'cancelled'].includes(state)) {
      await kysely
        .insertInto('jobApplierEvents')
        .values({
          eventKey: ['codex', row.requestId, state, row.attempts].join(':'),
          jobId: row.jobId,
          kind: row.kind,
          summary: row.kind + ' · ' + state,
          occurredAt: row.updatedAt,
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
    }
    return { state }
  },
})
