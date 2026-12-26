import { test, expect } from 'bun:test'
import { activityState, browserProgress, readyToSubmit } from '../src/lib/activity'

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
  expect(browserProgress(run)).toMatchObject({
    stalled: true,
    current: upload,
    done: 1,
    total: 2,
  })
  expect(browserProgress({ ...run, idleSeconds: 29 }).stalled).toBe(false)
  expect(browserProgress({ ...run, state: 'blocked' }).stalled).toBe(false)
  expect(browserProgress(undefined).stalled).toBe(false)
})
test('a blocked upload keeps the field status in the tray', () => {
  expect(browserProgress({ ...run, state: 'blocked', reason: 'fileAccess' })).toEqual({
    current: upload,
    done: 1,
    total: 2,
    stalled: false,
  })
})
test('the tray needs you before it shows work, news or idle', () => {
  const interview = { kind: 'interview', summary: 'Interview invitation', jobId: '1', url: null }
  const unmatched = { ...interview, jobId: null, url: 'https://mail.google.com/mail/u/' }
  const failed = { ...interview, kind: 'application', summary: 'application · failed' }
  expect(activityState(undefined, [], false)).toBe('idle')
  expect(activityState('last', [], false)).toBe('idle')
  expect(activityState('last', [interview], false)).toBe('arrived')
  expect(activityState('running', [interview], false)).toBe('working')
  expect(activityState('queued', [], false)).toBe('working')
  for (const state of ['ready', 'blocked', 'stalled'] as const)
    expect(activityState(state, [], false)).toBe('needs')
  expect(activityState('running', [], true)).toBe('needs')
  for (const update of [unmatched, failed, { ...interview, kind: 'inboxFailure' }])
    expect(activityState('running', [update], false)).toBe('needs')
})
