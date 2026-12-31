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

/** For the person's browser, where only the assistant can see the box. */
const readBack =
  'Read back the entire rendered textarea .value (or contenteditable innerText) using read-only browser evaluation, including all content above or below the scroll viewport. Visual wrapping is not a newline. Do not rely on screenshots, visible fragments, character counts or textContent. Call outreach_checkpoint action verify with the same identifiers, entry, degree and surface and observedText copied from this full readback, never from the claim. With sendAllowed:true recheck recipient and full value against the verified value immediately before you click Send.'

const tool = {
  name: 'outreach_checkpoint',
  description:
    'Claim for entry only, then do what `next` in its answer says. Verify, where `next` asks for it, with observedText read from the entire composer including whitespace. Only sendAllowed:true authorizes sending. Report sent after visible confirmation. Never use Message for a non-connection.',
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

/** The approved text while it is claimed. */
export async function approvedText(
  db: Store,
  { runId, jobId, id, revision }: z.infer<typeof SendContext>,
) {
  const now = await loadLead(db, jobId, id, revision)
  const claimed = now?.runId === runId && now.lead.state === 'sending' ? now.lead : null
  return claimed?.text ?? null
}

/**
 * Records a click in the background browser before it reaches the page, once the text is released.
 * A message is only sent by a click, so while `verifiedRevision` is empty it certainly was not.
 * False when the message is not this run's to send any more.
 */
export const recordClick = (
  db: Store,
  { runId, jobId, id, revision }: z.infer<typeof SendContext>,
  sends: boolean,
) =>
  inTransaction(db, async (tx) => {
    const now = await loadLead(tx, jobId, id, revision)
    if (now?.runId !== runId || now.lead.state !== 'sending') return false
    const verifiedRevision = sends ? revision : (now.lead.verifiedRevision ?? otherClick)
    await saveLead(tx, jobId, now.lead, { ...now.lead, verifiedRevision })
    return true
  })
const otherClick = 'other-click'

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
      return outcome.text === undefined ? outcome : { ...outcome, next: readBack }
    })
  },
}
