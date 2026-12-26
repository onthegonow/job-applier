import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkDue, nextWindow, windowsLeft } from '../../src/mail/windows.js'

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
  const unfinished = { ...row, lastAttempt: now }
  assert.equal(checkDue(unfinished, { ...at, enabled: false }, now), 'continue')
})
