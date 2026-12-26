import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkDecision, mailPrompt } from '../../src/mail/mail-decision.js'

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
