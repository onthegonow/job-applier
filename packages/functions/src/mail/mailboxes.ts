import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { SingletonServices } from '#pikku/function'
import { settings } from '../job-applier/inbox.js'
import { hasEnded, nextRun } from '../lib/start-once.js'
import { ErrorCode } from '../providers/contract.js'
import { collectTask, providerFor, startTask, type StartedTask } from '../providers/registry.js'
import { assumedAssistant } from '../providers/settings.js'
import { taskQueue } from '../providers/task-queue.js'
import { connectorsOf, mailboxKey } from './mail-scan.js'
import { gmailAccounts, sameMailbox } from './mail-source.js'
import {
  MailboxAnswer,
  MailboxesFound,
  type MailboxesAsked,
  type MailboxList,
} from './mail.schemas.js'

type Store = Kysely<DB>
type Runs = Pick<SingletonServices, 'kysely' | 'workflowService'>
const inbox = 'jobApplierInbox'

/** One lookup at a time for each assistant. Its run remembers what it found, as hashes. */
export const mailboxLookup = (provider: string) =>
  ({ workflow: 'lookUpMailboxes', key: 'mailboxes:' + provider }) as const

export const mailboxPrompt = [
  'Find out which mailboxes you can read here. Give their addresses and nothing else. Do not read, sum up or decide about any message, and change nothing.',
  'One Gmail connector reads one mailbox. More than one connector can have these tools, so look at every one of them and give one item for each.',
  'No tool names the account, so take the address from mail that the mailbox itself sent. Search once with `in:sent` and look at up to 5 of the newest results. Open one only if the results do not show who sent it.',
  'A thread found that way can also hold messages from other people. Use the sender of the messages that are marked as sent (label SENT). If no such mark is shown, use the only sender that is in every one of the threads. If the mailbox sent from several addresses, use the one that sent the most.',
  'Give null as the address when nothing was sent from the mailbox or any doubt is left. Never guess, and never take an address from a received message, a signature, a name, or what you know about the person or their account.',
  'Return only JSON {"mailboxes":[{"address":"the plain address, or null"}]}.',
].join('\n')

/** Keeps the addresses on the rows of their mailboxes. Until a check, such a row holds no more. */
async function keep(db: Store, addresses: (string | null)[]): Promise<MailboxesFound> {
  const named = new Map(
    addresses.flatMap((each) => (each ? [[mailboxKey(each), each.toLowerCase()] as const] : [])),
  )
  await db.transaction().execute(async (tx) => {
    const rows = await tx.selectFrom(inbox).select('mailbox').execute()
    const known = new Set(rows.map(({ mailbox }) => mailboxKey(mailbox)))
    const added = [...named].filter(([key]) => !known.has(key))
    if (added.length)
      await tx
        .insertInto(inbox)
        .values(added.map(([, mailbox]) => ({ mailbox })))
        .onConflict((c) => c.column('mailbox').doNothing())
        .execute()
  })
  return { mailboxes: [...named.keys()], unnamed: addresses.filter((each) => !each).length }
}

/** Reads the accounts itself where the app may call the connectors, and else asks the assistant. */
export async function askForMailboxes(
  db: Store,
  id: string,
  step: { invocationId: string; runId: string },
): Promise<MailboxesAsked> {
  const capability = 'connector.gmail.read'
  const connectors = connectorsOf(await providerFor(db, capability, id))
  if (connectors) return { asked: false, found: await keep(db, await connectors(gmailAccounts)) }
  const started = await startTask(
    db,
    {
      // The same on every attempt of this step, so a restart finds the task it started.
      taskId: step.invocationId,
      runId: step.runId,
      capability,
      prompt: mailboxPrompt,
      schema: MailboxAnswer,
      effort: 'medium',
      tools: [],
      deadlineMs: 10 * 60_000,
      signal: new AbortController().signal,
    },
    id,
  )
  return { asked: true, ...started }
}

export async function saveMailboxes(db: Store, task: StartedTask) {
  const { mailboxes } = await collectTask(db, task, MailboxAnswer)
  return keep(
    db,
    mailboxes.map(({ address }) => address),
  )
}

/** What the last lookup of the assistant in use found. The run knows how it went. */
export async function readMailboxes({ kysely, workflowService }: Runs): Promise<MailboxList> {
  const assistant = assumedAssistant()
  const at = (state: MailboxList['state'], rest: Partial<MailboxList> = {}): MailboxList => ({
    ...{ assistant, state, mailboxes: [], unnamed: 0, problem: null },
    ...rest,
  })
  if (!assistant || !workflowService) return at('none')
  const work = { ...mailboxLookup(assistant), again: 'never' as const }
  const run = await workflowService.getRun((await nextRun({ kysely, workflowService }, work)).runId)
  if (!run) return at('none')
  if (!hasEnded(run.status)) return at('looking')
  const found = run.status === 'completed' && MailboxesFound.safeParse(run.output).data
  if (!found) {
    const task = await taskQueue(kysely).ofRun(run.id)
    // The app stopped waiting for a task that nobody answered.
    const code = task?.state === 'cancelled' ? 'timeout' : (task?.errorCode ?? run.error?.message)
    // Without a mail tool, a connector session fails with this word.
    const problem = code === 'connector' ? 'unavailable' : ErrorCode.safeParse(code).data
    return at('failed', { problem: problem ?? null })
  }
  const saved = settings().mailbox
  const rows = await kysely.selectFrom(inbox).select('mailbox').execute()
  const byKey = new Map(rows.map(({ mailbox }) => [mailboxKey(mailbox), mailbox]))
  return at('found', {
    unnamed: found.unnamed,
    mailboxes: found.mailboxes.flatMap((key) => {
      const mailbox = byKey.get(key)
      if (!mailbox) return []
      // As the person wrote it, so that choosing it again changes nothing.
      return [saved && sameMailbox(saved, mailbox) ? saved : mailbox]
    }),
  })
}
