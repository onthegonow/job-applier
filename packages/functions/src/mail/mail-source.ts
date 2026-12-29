import { z } from 'zod'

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
  read(messageIds: string[]): Promise<Mail[]>
}

const address = (s?: string | null) => s?.trim().toLowerCase()
export const sameMailbox = (a?: string | null, b?: string | null) =>
  !!address(a) && address(a) === address(b)

const accounts = z.array(z.object({ profile_email: z.string().nullish(), link_id: z.string() }))
const Page = z.object({
  emails: z.array(z.object({ id: z.string(), email_ts: z.iso.datetime({ offset: true }) })),
  next_page_token: z.string().nullish(),
})
const Email = z.object({
  id: z.string(),
  thread_id: z.string(),
  email_ts: z.iso.datetime({ offset: true }),
  from_: z.string().nullish(),
  to: z.union([z.string(), z.array(z.string())]).nullish(),
  subject: z.string().nullish(),
  // Never the snippet: a message without its whole text was not read.
  body: z.string(),
})
const Emails = z.union([
  z.object({ emails: z.array(Email) }).transform((r) => r.emails),
  z.object({ messages: z.array(Email) }).transform((r) => r.messages),
  Email.transform((r) => [r]),
])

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
        const page = Page.parse(
          await call(search, {
            ...account,
            query: `after:${Math.floor(start / 1000) - 1} before:${Math.ceil(end / 1000)} -in:trash -in:spam -in:drafts`,
            max_results: 50,
            ...(token ? { next_page_token: token } : {}),
          }),
        )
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
      const one = 'gmail.read_email'
      const requests = takes(tools[many], 'message_ids')
        ? [[many, { message_ids: messageIds }] as const]
        : takes(tools[one], 'message_id')
          ? messageIds.map((id) => [one, { message_id: id }] as const)
          : []
      if (!requests.length) throw Error('connector')
      const emails: z.infer<typeof Email>[] = []
      for (const [tool, args] of requests) {
        const read = Emails.safeParse(await call(tool, { ...account, ...args }))
        if (!read.success) throw Error('connector')
        emails.push(...read.data)
      }
      return messageIds.map((id) => {
        const mail = emails.find((each) => each.id === id)
        if (!mail) throw Error('incomplete')
        return {
          messageId: id,
          threadId: mail.thread_id,
          sentAt: Date.parse(mail.email_ts),
          sender: mail.from_ ?? '',
          to: [mail.to ?? ''].flat().join(', '),
          subject: mail.subject ?? '',
          body: mail.body,
        }
      })
    },
  }
}
