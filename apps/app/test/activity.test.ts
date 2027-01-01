import { test, expect } from 'bun:test'
import {
  activityState,
  age,
  browserProgress,
  byOpportunity,
  itemLink,
  percentDone,
  readyToSubmit,
  recent,
  updatePage,
  workflowOutcome,
} from '../src/lib/activity'
import { focused } from '../src/lib/landing'
import { afterPluginUpdate, outdatedPlugin, type Setup } from '../src/lib/provider'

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
  const checked = ready.lastAction + '. Only the human check is left for you.'
  expect(readyToSubmit({ ...ready, lastAction: checked })).toBe(true)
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
  expect(browserProgress(undefined).stalled).toBe(false)
  // A blocked upload keeps its field status.
  expect(browserProgress({ ...run, state: 'blocked', reason: 'fileAccess' })).toEqual({
    current: upload,
    done: 1,
    total: 2,
    stalled: false,
  })
})
test('only the Needs-you list asks for the person, and a failed read is unknown, never idle', () => {
  const tray = { needs: 0, working: 0, updates: 0, problem: false }
  expect(activityState(tray)).toBe('idle')
  expect(activityState({ ...tray, updates: 2 })).toBe('arrived')
  expect(activityState({ ...tray, updates: 2, working: 1 })).toBe('working')
  expect(activityState({ ...tray, working: 1, needs: 1 })).toBe('needs')
  expect(activityState({ ...tray, problem: true })).toBe('unknown')
  expect(activityState({ ...tray, working: 1, problem: true })).toBe('unknown')
  // What the last good read asked for still stands.
  expect(activityState({ ...tray, needs: 1, problem: true })).toBe('needs')
})
test('work shows a percent only once it has started and has parts to count', () => {
  const progress = { done: 1, total: 3 }
  expect(percentDone({ state: 'running', progress })).toBe(33)
  expect(percentDone({ state: 'blocked', progress })).toBe(33)
  expect(percentDone({ state: 'queued', progress })).toBeNull()
  expect(percentDone({ state: 'unknown', progress })).toBeNull()
  expect(percentDone({ state: 'running', progress: null })).toBeNull()
  expect(percentDone({ state: 'running', progress: { done: 0, total: 0 } })).toBeNull()
})
test('items are grouped by opportunity in list order and link to the item itself', () => {
  const item = (key: string, jobId: string | null, focus: string | null = null) => ({
    key,
    jobId,
    focus,
    route: '/app/outreach' as const,
    tab: null,
  })
  const list = [item('a', '2', 'lead:in/x'), item('b', null), item('c', '1'), item('d', '2')]
  expect(
    byOpportunity(list).map(({ jobId, items }) => [jobId, items.map(({ key }) => key).join('')]),
  ).toEqual([
    ['2', 'ad'],
    [null, 'b'],
    ['1', 'c'],
  ])
  expect(itemLink(list[0])).toEqual({
    to: '/app/outreach',
    search: { jobId: '2', focus: 'lead:in/x' },
  })
  // The page reads its own kind of item back out of the link, and nothing else.
  const { focus } = itemLink(list[0]).search
  expect(['lead', 'field'].map((kind) => focused(focus, kind))).toEqual(['in/x', undefined])
  expect([focused('lead:', 'lead'), focused(undefined, 'lead')]).toEqual([undefined, undefined])
  expect(itemLink({ route: '/app', jobId: null, focus: 'mail:m1', tab: 'emails' })).toEqual({
    to: '/app',
    search: { focus: 'mail:m1', tab: 'emails' },
  })
})
test('news opens the page it is about and reads as an outcome, for a day', () => {
  expect(
    ['linkedinReply', 'fill', 'generateReviewedDocument', 'refreshLetterPdf', 'offer'].map(
      updatePage,
    ),
  ).toEqual(['/app/outreach', '/app/forms', '/app/resume', '/app/letters', '/app'])
  expect(workflowOutcome('generateReviewedDocument · failed')).toBe('failed')
  expect(workflowOutcome('Interview invitation')).toBeUndefined()
  const hour = 3600_000
  // An email sent long ago counts from when the app read it.
  const read = { occurredAt: -90 * hour, recordedAt: hour }
  expect(recent([{ occurredAt: hour, recordedAt: 0 }, read], 24 * hour)).toEqual([read])
  expect([age(0, 59_000), age(0, 2 * hour), age(0, 49 * hour)]).toEqual([
    { unit: 'minutes', count: 0 },
    { unit: 'hours', count: 2 },
    { unit: 'days', count: 2 },
  ])
})

test('the header updates the plugin of the main thread first, then that of the assistant in use', () => {
  type Tools = 'out_of_date' | 'connected'
  const setup = (claude: Tools, codex: Tools, state = 'checking', uploaded = false) =>
    ({
      assistants: [
        { id: 'codex', name: 'ChatGPT', installed: true, tools: codex, uploaded: false },
        { id: 'claude', name: 'Claude', installed: true, tools: claude, uploaded },
      ],
      mainThread: { assistant: 'claude', state },
      chosen: 'codex',
      about: 'codex',
    }) as unknown as Setup
  expect(outdatedPlugin(setup('out_of_date', 'out_of_date'))?.id).toBe('claude')
  expect(outdatedPlugin(setup('connected', 'out_of_date'))?.id).toBe('codex')
  expect(outdatedPlugin(setup('connected', 'connected'))).toBeUndefined()
  const alone = { ...setup('out_of_date', 'connected'), mainThread: null }
  expect(outdatedPlugin(alone)).toBeUndefined()

  const left = (...given: Parameters<typeof setup>) => afterPluginUpdate(setup(...given), 'claude')
  expect(left('connected', 'connected')).toMatch(/updated\. Open chats go on working/)
  expect(left('connected', 'connected', 'old_plugin')).toMatch(/updated\. Start a new chat there/)
  expect(left('out_of_date', 'connected', 'checking', true)).toMatch(/Remove that copy/)
})
