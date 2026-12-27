import { TooManyRequestsError } from '#pikku/error'
import { pikkuFunc, pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import settings from '../../../../release/settings.json' with { type: 'json' }
import {
  BugReportInput,
  BugReportKey,
  BugReportList,
  BugReportReceived,
  MailedBugReport,
  NoInput,
  UnmailedReports,
} from '../updates.schemas.js'
import { isOwner } from '../updates.security.js'

const hour = 60 * 60 * 1000
/** More than this in a day is not people reporting faults. The app asks again later. */
const DAILY = 200

export const receiveBugReport = pikkuSessionlessFunc({
  description:
    'Keep a bug report a person sent from the app, then mail it to the owner. The app’s ID makes a repeated send the same report.',
  auth: false,
  // nginx is the one proxy, and adds the address it saw. The count is kept in memory only, so no
  // address is stored.
  rateLimit: { limit: 10, windowMs: hour, ipHeader: 'x-forwarded-for', trustedProxies: 1 },
  input: BugReportInput,
  output: BugReportReceived,
  func: async ({ kysely, logger, ownerMail }, { id, body }, { rpc }) => {
    const now = Date.now()
    const known = await kysely
      .selectFrom('bugReport')
      .select('id')
      .where('id', '=', id)
      .executeTakeFirst()
    if (known) return { received: true as const }
    const { today } = await kysely
      .selectFrom('bugReport')
      .select(({ fn }) => fn.countAll<number>().as('today'))
      .where('receivedMs', '>', now - 24 * hour)
      .executeTakeFirstOrThrow()
    if (Number(today) >= DAILY) throw new TooManyRequestsError()
    await kysely
      .insertInto('bugReport')
      .values({ id, body, receivedMs: now, mail: 'waiting', mailMs: null })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute()
    if (ownerMail.ready)
      await rpc
        .startWorkflow('mailBugReports', {})
        .catch((error: unknown) =>
          logger.warn('The hourly check will mail this bug report.', error as Error),
        )
    return { received: true as const }
  },
})

/** An error that came before the message was handed over, or a refusal by the mail server. */
export function notSent(error: unknown) {
  const { code, responseCode, syscall, timeoutType } = (error ?? {}) as Record<string, unknown>
  return (
    Number(responseCode) >= 400 ||
    ['EAUTH', 'EDNS', 'EENVELOPE', 'ETLS'].includes(String(code)) ||
    ['connect', 'getaddrinfo'].includes(String(syscall)) ||
    ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT'].includes(String(timeoutType))
  )
}

export const mailBugReport = pikkuSessionlessFunc({
  description:
    'Mail one kept bug report to the owner, once. A send nobody can confirm is never repeated.',
  auth: false,
  input: BugReportKey,
  output: MailedBugReport,
  func: async ({ kysely, ownerMail }, { id }, { rpc }) => {
    const settle = (mail: 'waiting' | 'sent' | 'uncertain') =>
      kysely
        .updateTable('bugReport')
        .set({ mail, mailMs: Date.now() })
        .where('id', '=', id)
        .execute()
    if (!ownerMail.ready) return { mailed: false }
    const report = await kysely
      .updateTable('bugReport')
      .set({ mail: 'sending', mailMs: Date.now() })
      .where('id', '=', id)
      .where('mail', '=', 'waiting')
      .returning('body')
      .executeTakeFirst()
    // Another run has it, or it has gone out.
    if (!report) return { mailed: false }
    try {
      await rpc.invoke('email:emailSend', {
        from: `Job Applier <${settings.supportEmail}>`,
        to: settings.supportEmail,
        subject: `Job Applier bug report ${id.slice(0, 8)}`,
        text: `${report.body}\n\nReport ${id}`,
      })
    } catch (error) {
      await settle(notSent(error) ? 'waiting' : 'uncertain')
      throw error
    }
    await settle('sent')
    return { mailed: true }
  },
})

export const findUnmailedReports = pikkuSessionlessFunc({
  description: 'List the kept reports that have not gone out, once the server can mail.',
  auth: false,
  input: NoInput,
  output: UnmailedReports,
  func: async ({ kysely, ownerMail }) => {
    // The server ended in the middle of these. They may have gone out.
    await kysely
      .updateTable('bugReport')
      .set({ mail: 'uncertain' })
      .where('mail', '=', 'sending')
      .where('mailMs', '<', Date.now() - hour)
      .execute()
    if (!ownerMail.ready) return { reports: [] }
    const reports = await kysely
      .selectFrom('bugReport')
      .select('id')
      .where('mail', '=', 'waiting')
      .orderBy('receivedMs')
      .limit(20)
      .execute()
    return { reports }
  },
})

export const mailKeptBugReports = pikkuVoidFunc({
  description: 'Try the kept bug reports again, every hour.',
  func: async (_services, _input, { rpc }) => {
    await rpc.startWorkflow('mailBugReports', {})
  },
})

export const listBugReports = pikkuFunc({
  description: 'Give the owner the newest bug reports and whether each was mailed.',
  readonly: true,
  input: NoInput,
  output: BugReportList,
  permissions: { owner: isOwner },
  func: async ({ kysely }) => ({
    reports: await kysely
      .selectFrom('bugReport')
      .select(['id', 'body', 'receivedMs', 'mail'])
      .orderBy('receivedMs', 'desc')
      .limit(100)
      .execute(),
  }),
})
