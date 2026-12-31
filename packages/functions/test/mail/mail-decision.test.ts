import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkDecision, mailPrompt } from '../../src/mail/mail-decision.js'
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
