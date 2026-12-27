// What a worker may do with one approved message, decided from the saved records on every call.
import { z } from 'zod'
import type { StepHandler } from '../providers/task-steps.js'
import {
  active,
  browserRun,
  contactedElsewhere,
  inTransaction,
  jobs,
  loadBoard,
  loadLead,
  routeOutreach,
  saveLead,
  submitted,
  type Lead,
  type Store,
} from './outreach.js'
import { OutreachCheckpoint, OutreachMessage, OutreachRun } from './outreach.schemas.js'
import { digest } from './storage.js'

/** Stored with the task: IDs, and a digest of the employer the message was checked against. */
export const SendContext = OutreachRun.extend(OutreachMessage.shape).extend({ company: z.string() })
export const companyDigest = (company: string) => digest(company)

const tool = {
  name: 'outreach_checkpoint',
  description:
    'Claim for entry only. Verify with observedText read from the entire composer including whitespace. Only sendAllowed:true authorizes sending. Report sent after visible confirmation. Never use Message for a non-connection.',
  inputSchema: z.toJSONSchema(OutreachCheckpoint),
}

const underWay = async (db: Store, runId: string) =>
  Boolean(
    await db
      .selectFrom('workflowRuns')
      .select('workflowRunId')
      .where('workflowRunId', '=', runId)
      .where('status', 'in', ['running', 'suspended'])
      .executeTakeFirst(),
  )

/** The approved text while it is claimed, and whether its readback was verified. */
export async function approvedText(
  db: Store,
  { runId, jobId, id, revision }: z.infer<typeof SendContext>,
) {
  const now = await loadLead(db, jobId, id, revision)
  const claimed = now?.runId === runId && now.lead.state === 'sending' ? now.lead : null
  return {
    text: claimed?.text ?? null,
    verified: claimed?.verifiedRevision === revision,
  }
}

/**
 * The text is released once, by moving this exact revision from queued to sending. Every refusal
 * is `{ stop: true }`, and a stopped message is never released again.
 */
export const outreachSteps: StepHandler = {
  tools: [tool],
  answer: async (s, context, { name, input }) => {
    const { runId, jobId, id, revision, company } = SendContext.parse(context)
    const { data: args } = OutreachCheckpoint.safeParse(input)
    if (name !== tool.name || args?.revision !== revision || args.profile !== id)
      return { stop: true }
    const job = (await jobs(s)).find((j) => j.id === jobId)
    return inTransaction(s.kysely, async (tx) => {
      const now = await loadLead(tx, jobId, id, revision)
      if (!now || now.runId !== runId || (await browserRun(tx)) !== runId) return { stop: true }
      if ((await loadBoard(tx, jobId))?.account !== args.account) return { stop: true }
      if (
        args.action !== 'sent' &&
        (!job ||
          !active(job) ||
          !submitted(job) ||
          companyDigest(job.company) !== company ||
          !(await underWay(tx, runId)) ||
          (await contactedElsewhere(tx, jobId, [id])).size)
      )
        return { stop: true }
      const next: Lead = { ...now.lead }
      const outcome = routeOutreach(next, args)
      if (
        outcome.saved &&
        !next.invite &&
        args.thread?.startsWith('https://www.linkedin.com/messaging/thread/')
      )
        next.thread = args.thread
      await saveLead(tx, jobId, now.lead, next)
      return outcome
    })
  },
}
