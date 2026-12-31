import { z } from 'zod'
import { GmailMessage, header, textOf, UnknownForm } from './gmail-message.js'

/** The app's own calls to the person's connectors, for an assistant that allows them. */
export type ConnectorSession = {
  tools: Record<string, { inputSchema?: unknown; _meta?: { link_accounts?: unknown } }>
  call(tool: string, args: Record<string, unknown>): Promise<unknown>
}
export type Connectors = <T>(use: (session: ConnectorSession) => Promise<T>) => Promise<T>

export type Mail = {
  messageId: string
  threadId: string
  sentAt: number
  sender: string
  to: string
  subject: string
  body: string
}
export type MailWindow = { mailbox: string; start: number; end: number }

/** Only fetches mail. It never sorts, drops or judges a message. */
export interface MailSource {
  /** IDs of everything sent or received in the window, oldest first. */
  list(window: MailWindow): Promise<string[]>
  /** The messages whose whole text could be read. `unread` has the IDs of the others. */
  read(messageIds: string[]): Promise<{ mail: Mail[]; unread: string[] }>
}

const address = (s?: string | null) => s?.trim().toLowerCase()
export const sameMailbox = (a?: string | null, b?: string | null) =>
  !!address(a) && address(a) === address(b)

const accounts = z.array(z.object({ profile_email: z.string().nullish(), link_id: z.string() }))
const Page = z.object({
  emails: z.array(z.object({ id: z.string(), email_ts: z.iso.datetime({ offset: true }) })),
  next_page_token: z.string().nullish(),
})
const Messages = z.object({ responses: z.array(z.unknown()) })
/** The connector reads this many at once and passes over the rest without a word. */
const batch = 100

const takes = (tool: { inputSchema?: unknown } | undefined, name: string) =>
  Object.hasOwn((tool?.inputSchema as { properties?: object } | undefined)?.properties ?? {}, name)

/** The address of every connected account, or null where the connector does not name it. */
export async function gmailAccounts({ tools, call }: ConnectorSession): Promise<(string | null)[]> {
  const profile = 'gmail.get_profile'
  if (!tools[profile]) return []
  const links = tools[profile]._meta?.link_accounts
  const found =
    links == null
      ? [z.object({ email: z.string() }).parse(await call(profile, {})).email]
      : accounts.parse(links).map((link) => link.profile_email)
  return found.map((each) => z.email().max(254).safeParse(each?.trim()).data ?? null)
}

/** Reads one mailbox, after checking that the connected account is that mailbox. */
export async function gmailSource(
  { tools, call }: ConnectorSession,
  mailbox: string,
): Promise<MailSource> {
  const [profile, search] = ['gmail.get_profile', 'gmail.search_emails']
  if (!tools[profile] || !tools[search]) throw Error('connector')
  const links = tools[profile]._meta?.link_accounts
  const matches = accounts
    .parse(links ?? [])
    .filter((link) => sameMailbox(link.profile_email, mailbox))
  if (links != null && matches.length !== 1) throw Error('mailbox')
  const account = matches.length ? { link_id: matches[0].link_id } : {}
  const { email } = z.object({ email: z.string() }).parse(await call(profile, account))
  if (!sameMailbox(email, mailbox)) throw Error('mailbox')

  return {
    async list({ start, end }) {
      const found = new Map<string, number>()
      const seen = new Set<string>()
      let token: string | undefined
      do {
        const answer = await call(search, {
          ...account,
          query: `after:${Math.floor(start / 1000) - 1} before:${Math.ceil(end / 1000)} -in:trash -in:spam -in:drafts`,
          max_results: 50,
          ...(token ? { next_page_token: token } : {}),
        })
        const { data: page } = Page.safeParse(answer)
        if (!page) throw new UnknownForm(search, answer)
        for (const { id, email_ts } of page.emails) {
          const at = Date.parse(email_ts)
          if (at >= start && at < end) found.set(id, at)
        }
        token = page.next_page_token || undefined
        if (token && seen.has(token)) throw Error('incomplete')
        if (token) seen.add(token)
      } while (token)
      return [...found].sort((a, b) => a[1] - b[1]).map(([id]) => id)
    },

    async read(messageIds) {
      const many = 'gmail.batch_read_email'
      if (!takes(tools[many], 'message_ids')) throw Error('connector')
      const mail: Mail[] = []
      for (let at = 0; at < messageIds.length; at += batch) {
        const ids = messageIds.slice(at, at + batch)
        const answer = await call(many, { ...account, message_ids: ids })
        const { data } = Messages.safeParse(answer)
        const known = data?.responses.flatMap((each) => GmailMessage.safeParse(each).data ?? [])
        // One odd message among others is only that. When all are odd, the form has changed.
        if (!known || (data!.responses.length && !known.length)) throw new UnknownForm(many, answer)
        if (!known.length) throw Error('incomplete')
        for (const id of ids) {
          const found = known.find((each) => each.id === id)
          // Never the snippet: a message without its whole text was not read.
          const body = found ? textOf(found.payload) : null
          if (!found || body === null) continue
          const { thread_id: threadId, internal_date, payload } = found
          mail.push({
            messageId: id,
            threadId,
            sentAt: Number(internal_date),
            sender: header(payload, 'from')[0] ?? '',
            to: header(payload, 'to').join(', '),
            subject: header(payload, 'subject')[0] ?? '',
            body,
          })
        }
      }
      const read = new Set(mail.map(({ messageId }) => messageId))
      return { mail, unread: messageIds.filter((id) => !read.has(id)) }
    },
  }
}
