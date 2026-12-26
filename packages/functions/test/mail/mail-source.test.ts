import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gmailSource, type ConnectorSession } from '../../src/mail/mail-source.js'

const mailbox = 'person@example.org'
const window = { mailbox, start: 1_000_000, end: 2_000_000 }
const mail = { id: 'a', thread_id: 't', email_ts: new Date(1_500_000).toISOString() }
const links = [
  { profile_email: 'work@example.org', link_id: 'work' },
  { profile_email: mailbox, link_id: 'personal' },
]
const session = (
  answer: (tool: string, args: Record<string, unknown>) => unknown,
  link_accounts: unknown = links,
): ConnectorSession => ({
  tools: {
    'gmail.get_profile': { _meta: { link_accounts } },
    'gmail.search_emails': {},
    'gmail.batch_read_email': { inputSchema: { properties: { message_ids: {} } } },
  },
  call: async (tool, args) => {
    assert.equal(args.link_id, 'personal')
    return tool === 'gmail.get_profile' ? { email: mailbox } : answer(tool, args)
  },
})

void test('every page is read once from the configured account', async () => {
  let pages = 0
  const source = await gmailSource(
    session((_, args) => {
      pages++
      return { emails: [mail], next_page_token: args.next_page_token ? null : 'more' }
    }),
    mailbox,
  )
  assert.deepEqual(await source.list(window), ['a'])
  assert.equal(pages, 2)
})

void test('a repeated page, another account and a message without its text all stop the check', async () => {
  const looping = await gmailSource(
    session(() => ({ emails: [], next_page_token: 'same' })),
    mailbox,
  )
  await assert.rejects(looping.list(window), /incomplete/)
  await assert.rejects(
    gmailSource(
      session(() => assert.fail(), [...links, ...links]),
      mailbox,
    ),
    /mailbox/,
  )
  const partial = await gmailSource(
    session(() => ({ emails: [{ ...mail, snippet: 'Only the start' }] })),
    mailbox,
  )
  await assert.rejects(partial.read(['a']), /connector/)
  const missing = await gmailSource(
    session(() => ({ emails: [{ ...mail, body: 'Whole' }] })),
    mailbox,
  )
  await assert.rejects(missing.read(['a', 'b']), /incomplete/)
})
