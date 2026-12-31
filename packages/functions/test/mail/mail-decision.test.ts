import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkDecision, mailPrompt } from '../../src/mail/mail-decision.js'
import { UnknownForm } from '../../src/mail/gmail-message.js'
import { gmailSource, type ConnectorSession } from '../../src/mail/mail-source.js'
import { checkDue, mailDueAt, nextWindow, windowsLeft } from '../../src/mail/windows.js'

const jobs = new Set(['1', '2'])
const text = 'Quick chat?\nWe would like to  discuss the Head of\nProduct role.'
const sure = {
  aboutJob: true,
  jobId: '1',
  sure: true,
  otherJobs: ['2'],
  matchQuote: 'discuss the head of product role',
}

void test('only a sure answer about a known job with a real quote is filed', () => {
  assert.deepEqual(checkDecision(sure, jobs, text), { state: 'filed', jobId: '1' })
  const review = (change: object, body: string | null = text) =>
    checkDecision({ ...sure, ...change }, jobs, body)
  const both = { state: 'review', candidates: ['1', '2'] }
  assert.deepEqual(review({ sure: false }), both)
  assert.deepEqual(review({ matchQuote: 'You are hired' }), both)
  assert.deepEqual(review({ matchQuote: ' ' }), both)
  assert.deepEqual(review({ jobId: '9' }), { state: 'review', candidates: ['2'] })
  assert.deepEqual(review({ aboutJob: false }), { state: 'not-job' })
  // Without the text nobody can check the quote, but there must still be one.
  assert.deepEqual(review({}, null), { state: 'filed', jobId: '1' })
  assert.deepEqual(review({ matchQuote: null }, null), both)
})

void test('both ways of reading get the same instructions and context', () => {
  const task = {
    window: { mailbox: 'person@example.org', start: 0, end: 86400000 },
    applications: [
      {
        jobId: '1',
        company: 'Example',
        role: 'Lead',
        status: 'Closed',
        applied: '',
        hidden: true,
        recruiter: 'Alex',
        contacts: [],
      },
    ],
    filings: [{ threadId: 'aaaaaaaaaa', sender: 'a@example.org', jobId: '1', filedBy: 'person' }],
    known: ['bbbbbbbbbb'],
  }
  const reads = mailPrompt({ ...task, supplied: null })
  const supplied = mailPrompt({ ...task, supplied: [] })
  const shared = (prompt: string) => {
    const parts = prompt.split('\n\n')
    const work = parts.findIndex((p) => /^(Read the messages yourself|The messages are)/.test(p))
    return [...parts.slice(0, work), ...parts.slice(work + 1, work + 3)]
  }
  assert.deepEqual(shared(reads), shared(supplied))
  assert.match(reads, /person@example\.org[\s\S]*after:0 before:86400[\s\S]*bbbbbbbbbb/)
  assert.match(reads, /"company":"Example"[\s\S]*"hidden":true/)
})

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

void test('a repeated page and another account stop the check', async () => {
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
})

/** One part of a message as the connector gives it. */
const part = (mime_type: string, content: string | null, more: object = {}) => ({
  ...{ part_id: '0', mime_type, filename: '', headers: [], parts: null },
  ...{
    body: { size: content?.length ?? 9, content, base64_url_content: null, attachment_id: null },
  },
  ...more,
})
const many = (kind: string, ...parts: object[]) =>
  part('multipart/' + kind, null, { body: { size: 0 }, parts })
const file = part('application/pdf', null, {
  filename: 'offer.pdf',
  body: { size: 9000, content: null, attachment_id: 'x' },
})
const message = (id: string, payload: object) => ({
  ...{ id, thread_id: 't', internal_date: '1500000000000', snippet: 'Only the start' },
  payload: {
    ...payload,
    headers: [
      { name: 'from', value: 'Ada <ada@example.org>' },
      { name: 'TO', value: mailbox },
      { name: 'Subject', value: 'Hello ' + id },
    ],
  },
})
const readAll = async (responses: unknown[], ids: string[]) =>
  (
    await gmailSource(
      session(() => ({ responses })),
      mailbox,
    )
  ).read(ids)

void test('a message is read from its parts: plain text first, then HTML, never a snippet or a file', async () => {
  const html = '<style>p{}</style><p>Dear&nbsp;Ada,</p><div>come<br>on Monday</div>'
  const words = 'Dear Ada,\ncome\non Monday'
  const encoded = Buffer.from('Grüße', 'latin1').toString('base64url')
  const latin = { headers: [{ name: 'content-type', value: 'text/plain; charset="iso-8859-1"' }] }
  const forms: Record<string, [object, string]> = {
    plain: [part('text/plain', 'Whole text'), 'Whole text'],
    html: [part('text/html', html), words],
    nested: [
      many(
        'mixed',
        many('alternative', part('text/plain', 'Plain'), many('related', part('text/html', html))),
        file,
      ),
      'Plain',
    ],
    blankPlain: [many('alternative', part('text/plain', ' '), part('text/html', html)), words],
    encoded: [
      many(
        'mixed',
        part('text/plain', null, { ...latin, body: { size: 5, base64_url_content: encoded } }),
      ),
      'Grüße',
    ],
    file: [many('mixed', file), ''],
    invitation: [part('text/calendar', 'BEGIN:VCALENDAR'), ''],
  }
  const ids = Object.keys(forms)
  // The text of the last one was left out, and one is no longer there.
  const lost = message('lost', many('mixed', part('text/plain', null), part('text/plain', 'Rest')))
  const responses = [...ids.map((id) => message(id, forms[id][0])), lost, { id: 'odd' }]
  const { mail, unread } = await readAll(responses, [...ids, 'lost', 'odd', 'gone'])
  assert.deepEqual(
    Object.fromEntries(mail.map(({ messageId, body }) => [messageId, body])),
    Object.fromEntries(ids.map((id) => [id, forms[id][1]])),
  )
  assert.deepEqual(unread, ['lost', 'odd', 'gone'])
  assert.deepEqual(
    { ...mail[0], body: '' },
    {
      ...{ messageId: 'plain', threadId: 't', sentAt: 1_500_000_000_000 },
      ...{ sender: 'Ada <ada@example.org>', to: mailbox, subject: 'Hello plain', body: '' },
    },
  )
})

void test('a form nobody knows stops the check, and its log has names and types only', async () => {
  const good = message('a', part('text/plain', 'Private words'))
  for (const answer of [
    { emails: [{ id: 'a', body: 'Private words' }] },
    { responses: [{ ...good, internal_date: '2017-07-14T02:40:00Z' }] },
    {
      responses: [{ ...good, 'ada@example.org': 'Private words' }].map(
        ({ id: _, ...rest }) => rest,
      ),
    },
  ]) {
    const source = await gmailSource(
      session(() => answer),
      mailbox,
    )
    const error = await source.read(['a']).catch((e: unknown) => e)
    assert.ok(error instanceof UnknownForm)
    assert.equal(error.message, 'format')
    assert.match(error.structure, /^gmail\.batch_read_email \{.*"string"/)
    assert.doesNotMatch(error.structure, /Private|example|2017|Hello/)
  }
  await assert.rejects(readAll([], ['a']), /incomplete/)
})

const hour = 3600000
const day = 24 * hour
const now = Date.UTC(2026, 0, 1)

void test('windows start at the last check, and only a new mailbox reaches back 60 days', () => {
  assert.deepEqual(nextWindow({ cursorMs: null }, now), {
    start: now - 60 * day,
    end: now - 59 * day,
  })
  assert.deepEqual(nextWindow({ cursorMs: now - 2 * hour }, now), {
    start: now - 3 * hour,
    end: now,
  })
  const asleep = nextWindow({ cursorMs: now - 10 * day }, now)!
  assert.deepEqual(asleep, { start: now - 10 * day - hour, end: now - 9 * day - hour })
  assert.equal(nextWindow({ cursorMs: now }, now), null)
  assert.equal(nextWindow({ cursorMs: now + day }, now), null, 'the clock moved back')
  assert.equal(windowsLeft(now - hour, now), 1)
  assert.equal(windowsLeft(now - 10 * day, now), 11)
  // A first read that stopped half-way goes on to its own end, and later mail has its own window.
  const first = { cursorMs: now - 3 * hour, backfillUntil: now - 2 * hour }
  assert.equal(nextWindow(first, now)!.end, first.backfillUntil)
  assert.equal(nextWindow({ ...first, cursorMs: first.backfillUntil }, now)!.end, now)
  assert.equal(windowsLeft(first.cursorMs, now, first.backfillUntil), 2)
})

void test('a check is due from the last success, waits after a failure and is finished', () => {
  const at = { enabled: true, hours: 8 }
  const row = { cursorMs: now - 8 * hour, lastAttempt: now - 8 * hour, lastError: null }
  assert.equal(checkDue(undefined, at, now), 'start')
  assert.equal(checkDue(row, at, now), 'start')
  assert.equal(checkDue(row, at, now - 1), null)
  assert.equal(checkDue(row, { ...at, enabled: false }, now), null)
  const failed = { ...row, lastError: 'quota' }
  assert.equal(checkDue({ ...failed, lastAttempt: now - hour / 4 }, at, now), null)
  assert.equal(checkDue({ ...failed, lastAttempt: now - hour / 2 }, at, now), 'start')
  // The header counts down to the very moment from which a check starts.
  assert.equal(mailDueAt(row, 8), now)
  assert.equal(mailDueAt({ ...failed, lastAttempt: now }, 8), now + hour / 2)
  const unfinished = { ...row, lastAttempt: now }
  assert.equal(checkDue(unfinished, { ...at, enabled: false }, now), 'continue')
})
