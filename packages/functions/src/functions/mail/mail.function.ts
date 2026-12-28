import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { NotFoundError } from '#pikku/error'
import { settings } from '../../job-applier/inbox.js'
import { fileMail } from '../../mail/mail-store.js'
import { MailItem, MovesForward } from '../../mail/mail.schemas.js'
import { JobId } from '../../schemas/applications/application-cli.schemas.js'

export const MailToSettleInput = z.object({})
export const MailToSettle = z.object({
  /** Messages the assistant could not file with confidence, most pressing first. */
  mail: z.array(
    MailItem.pick({
      messageId: true,
      sender: true,
      subject: true,
      sentAt: true,
      kind: true,
      summary: true,
    }).extend({
      /** The applications the assistant named, its best reading first. */
      suggested: z.array(JobId),
      movesForward: MovesForward,
      url: z.string(),
    }),
  ),
})
export const SettleMailInput = z.object({
  messageId: MailItem.shape.messageId,
  /** The application it belongs to, or null when it is not about one. */
  jobId: JobId.nullable(),
})
export const SettleMailOutput = z.object({ settled: z.enum(['filed', 'dismissed', 'already']) })

export const listMailToSettle = pikkuSessionlessFunc({
  mcp: true,
  description: 'List the emails that wait for the person to say which application they are about.',
  auth: false,
  readonly: true,
  input: MailToSettleInput,
  output: MailToSettle,
  func: async ({ kysely }) => {
    const { mailbox } = settings()
    if (!mailbox) return { mail: [] }
    const rows = await kysely
      .selectFrom('jobApplierMail')
      .select([
        'messageId',
        'sender',
        'subject',
        'sentAt',
        'kind',
        'summary',
        'jobId',
        'candidatesJson',
        'movesForward',
      ])
      .where('mailbox', '=', mailbox)
      .where('state', '=', 'review')
      // Mail that says an application is moving comes first, then the newest.
      .orderBy((eb) => eb.case().when('movesForward', '=', 'yes').then(0).else(1).end())
      .orderBy('sentAt', 'desc')
      .orderBy('messageId')
      .execute()
    const link = 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(mailbox) + '#all/'
    return {
      mail: rows.map(({ jobId, candidatesJson, kind, movesForward, ...row }) => ({
        ...row,
        kind: kind as MailItem['kind'],
        movesForward: movesForward as MailItem['movesForward'],
        // Only what the assistant named after reading the message. Nothing is matched here.
        suggested: [
          ...new Set([...(jobId ? [jobId] : []), ...(JSON.parse(candidatesJson) as string[])]),
        ],
        url: link + row.messageId,
      })),
    }
  },
})

export const settleMail = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save the person’s decision on one waiting email: the application it is about, or none.',
  auth: false,
  input: SettleMailInput,
  output: SettleMailOutput,
  func: async ({ kysely }, { messageId, jobId }) => {
    const { mailbox } = settings()
    const waiting = mailbox
      ? await kysely
          .selectFrom('jobApplierMail')
          .select('state')
          .where('mailbox', '=', mailbox)
          .where('messageId', '=', messageId)
          .executeTakeFirst()
      : undefined
    if (!mailbox || !waiting) throw new NotFoundError('Message not found.')
    // Settled already, in another window or by a later check. That decision stands.
    if (waiting.state !== 'review') return { settled: 'already' as const }
    await fileMail(kysely, { mailbox, messageId, jobId })
    return { settled: jobId ? ('filed' as const) : ('dismissed' as const) }
  },
})
