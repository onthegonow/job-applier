import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { CodexResult, CodexStatus, CodexTicket } from '../../job-applier/codex.schemas.js'
import { executeCodex } from '../../job-applier/codex-actions.js'
import { lookup, recoverRuns, status, type Store } from '../../job-applier/codex-queue.js'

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
    for (const ticket of await recoverRuns(kysely, recordOutcome))
      await rpc.startWorkflow('dispatchCodex', ticket)
  },
})

export const publishCodexOutcome = pikkuSessionlessFunc({
  description: 'Publish a durable outcome once, independently of running the browser turn.',
  input: CodexTicket,
  output: CodexResult,
  func: async ({ kysely }, ticket) => {
    const row = await lookup(kysely, ticket)
    const { state } = await status(kysely, ticket)
    if (row) await recordOutcome(kysely, { ...row, state })
    return { state }
  },
})
