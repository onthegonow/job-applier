import { test, expect } from 'bun:test'
import { browserProgress, readyToSubmit } from '../src/lib/activity'

const ready = {
  requests: [],
  status: 'Preparing',
  applied: '',
  lastAction: 'Ready to submit – form complete',
}
const upload = { number: 4, state: 'retrying', issue: 'fileAccess', attempts: 2 } as const
const running = {
  state: 'running',
  reason: null,
  threadId: null,
  idleSeconds: 30,
  progress: {
    activityAt: 100,
    fields: [{ number: 2, state: 'existing' as const, attempts: 1 }, upload],
  },
} as const
const run = { ...running, progress: { ...running.progress, fields: [...running.progress.fields] } }

test('show ready only for a complete form awaiting submission', () => {
  expect(readyToSubmit(ready)).toBe(true)
  expect(readyToSubmit({ ...ready, lastAction: 'Ready to submit - form complete' })).toBe(true)
  expect(readyToSubmit({ ...ready, lastAction: 'Page complete – ready for Next.' })).toBe(false)
  expect(readyToSubmit({ ...ready, status: 'Applied' })).toBe(false)
  expect(readyToSubmit({ ...ready, applied: '2026-12-23' })).toBe(false)
  expect(
    readyToSubmit({
      ...ready,
      requests: [{ kind: 'fill', createdAt: 'now', token: '123', answerIds: [] }],
    }),
  ).toBe(false)
})
test('keep live progress and warn at 30 seconds only on running actions', () => {
  expect(browserProgress(run, 'a')).toMatchObject({
    stalled: true,
    current: upload,
    done: 1,
    total: 2,
  })
  expect(browserProgress({ ...run, idleSeconds: 29 }, 'a').stalled).toBe(false)
  expect(browserProgress({ ...run, state: 'blocked' }, 'a').stalled).toBe(false)
  expect(browserProgress(undefined, 'a').stalled).toBe(false)
})
test('reopen upload help on a distinct file access failure but not a polling tick or generic errors', () => {
  const key = browserProgress(run, 'a').failure
  expect(key).toBeDefined()
  expect(browserProgress({ ...run, idleSeconds: 35 }, 'a').failure).toBe(key)
  expect(browserProgress(run, 'b').failure).not.toBe(key)
  expect(
    browserProgress(
      { ...run, progress: { activityAt: 100, fields: [{ ...upload, attempts: 3 }] } },
      'a',
    ).failure,
  ).not.toBe(key)
  expect(
    browserProgress({ ...run, state: 'blocked', reason: 'fileAccess', progress: undefined }, 'a')
      .failure,
  ).toBeDefined()
  expect(
    browserProgress({ ...run, state: 'blocked', reason: 'permission', progress: undefined }, 'a')
      .failure,
  ).toBeUndefined()
  expect(
    browserProgress(
      { ...run, progress: { activityAt: 100, fields: [{ ...upload, issue: 'upload' }] } },
      'a',
    ).failure,
  ).toBeUndefined()
  expect(
    browserProgress(
      { ...run, progress: { activityAt: 100, fields: [{ ...upload, state: 'existing' }] } },
      'a',
    ).failure,
  ).toBeUndefined()
  expect(browserProgress({ ...run, state: 'done' }, 'a').failure).toBeUndefined()
})
