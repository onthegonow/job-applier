import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { jobIds, jobs as seeded } from '../lib/fixtures/areas/applications.js'
import { mailbox } from '../lib/fixtures/areas/mail.js'
import { mail } from '../lib/fixtures/flows/answers.js'
import { requestMailbox } from '../lib/fixtures/flows/seeds.js'
import { eventually, page, put } from '../lib/fixtures/flows/calls.js'

const hour = 3_600_000
const { scheduled, newsletter, offer, unsure } = mail.sent

type Page = ReturnType<typeof page>
export type Statuses = Record<string, string>
/** Without the postings that other work has added to this tracker. */
const statuses = async ({ post }: Page): Promise<Statuses> => {
  const { jobs } = await post('/editor/tracker', {})
  const known = jobs.filter(({ id }) => seeded.some((job) => job.id === id))
  return Object.fromEntries(known.map(({ id, status }) => [id, status]))
}
/** What the activity list shows as news. */
const news = async ({ post }: Page) =>
  (await post('/editor/actions', {})).done
    .filter(({ url }) => url)
    .map(({ jobId, kind, summary, url }) => ({
      ...{ jobId, kind, summary },
      id: url!.split('/').at(-1)!,
    }))
const unsettled = async ({ post }: Page) =>
  (await post('/mail/review', {})).mail.map(({ messageId }) => messageId)

export const looksForMailboxes = pikkuScenarioStep<void, { state: string }>({
  name: 'looksForMailboxes',
  description: 'asks which mailboxes the assistant can read',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { state } = await page(scenarioStep).post('/mail/mailboxes/find', {})
    assert.equal(state, 'looking')
    return { state }
  },
})

export const choosesAMailbox = pikkuScenarioStep<void, { chosen: string }>({
  name: 'choosesAMailbox',
  description: 'finds the mailboxes in a list and chooses one, which leaves the interval as it was',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const before = await post('/editor/mail/settings', {})
    const { mailboxes } = await eventually('the list of mailboxes', async () => {
      const list = await post('/mail/mailboxes', {})
      return list.state !== 'looking' && list
    })
    assert.deepEqual(mailboxes, [mailbox, requestMailbox])
    // The lookup itself changed nothing.
    assert.deepEqual(await post('/editor/mail/settings', {}), before)
    const saved = await post('/editor/mail/settings', { mailbox })
    assert.deepEqual(saved, { mailbox, enabled: before.enabled })
    return { chosen: mailbox }
  },
})

/** What the pages showed before the check. */
export type BeforeTheCheck = { statuses: Statuses; waiting: string[]; news: string[] }

export const lastCheckWasYesterday = pikkuScenarioStep<void, BeforeTheCheck>({
  name: 'lastCheckWasYesterday',
  description: 'has the mail check on, and the last one was 30 hours ago',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const settings = { mailbox, enabled: true, scanIntervalHours: 8 }
    put('app/local/inbox-settings.json', JSON.stringify(settings))
    const app = page(scenarioStep)
    const before = await statuses(app)
    assert.notEqual(before[jobIds.applied], 'Interview Scheduled')
    assert.notEqual(before[jobIds.interview], 'Offer')
    const shown = (await news(app)).map(({ id }) => id)
    return { statuses: before, waiting: await unsettled(app), news: shown }
  },
})

export const readsOnlyNewMail = pikkuScenarioStep<{ notes: string[] }, { read: number }>({
  name: 'readsOnlyNewMail',
  description: 'read every message since the last check, whoever sent it, and none from before',
  default: async (_services, { notes }) => {
    assert.deepEqual(
      notes,
      [scheduled, newsletter, offer, unsure].map(({ id }) => id),
    )
    return { read: notes.length }
  },
})

export const mailCheckEnds = pikkuScenarioStep<{ since: number }, { checkedAt: number }>({
  name: 'mailCheckEnds',
  description: 'the mail check ends',
  default: async (_services, { since }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { lastCheck } = await eventually('the mail check to end', async () => {
      const { working, mail } = await post('/editor/actions', {})
      return mail.lastCheck > since && !working.some(({ kind }) => kind === 'mailCheck') && mail
    })
    assert.ok(lastCheck > Date.now() - 2 * hour)
    // The header counts down to the next one, eight hours after this.
    const { checks } = await post('/editor/actions', {})
    const next = checks.find(({ kind }) => kind === 'mail')
    assert.deepEqual([next?.state, next?.at], ['scheduled', lastCheck + 8 * hour])
    return { checkedAt: lastCheck }
  },
})

export const seesWhatMoved = pikkuScenarioStep<BeforeTheCheck, { moved: Statuses }>({
  name: 'seesWhatMoved',
  description: 'sees the applications that the mail moved, and all of it as news',
  virtualUser: true,
  default: async (_services, before, { scenarioStep }) => {
    const app = page(scenarioStep)
    const moved: Statuses = {
      ...before.statuses,
      [jobIds.applied]: 'Interview Scheduled',
      [jobIds.interview]: 'Offer',
    }
    assert.deepEqual(await statuses(app), moved)
    // News is what the check just read, also when it was sent more than a day ago.
    const shown = [
      { ...scheduled, jobId: jobIds.applied },
      { ...offer, jobId: jobIds.interview },
      { ...unsure, jobId: null },
    ].map(({ id, jobId, decision }) => {
      return { jobId, kind: decision!.kind, summary: decision!.summary, id }
    })
    const added = (await news(app)).filter(({ id }) => !before.news.includes(id))
    assert.deepEqual(added, shown)
    return { moved }
  },
})

export const filesTheUnsureMessage = pikkuScenarioStep<
  { moved: Statuses; waiting: string[] },
  { moved: Statuses }
>({
  name: 'filesTheUnsureMessage',
  description: 'says which application the unsure message is about, and that one moves too',
  virtualUser: true,
  default: async (_services, { moved, waiting }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const { mail } = await app.post('/mail/review', {})
    const [asked, ...rest] = mail.filter(({ messageId }) => !waiting.includes(messageId))
    assert.deepEqual([asked.messageId, rest.length], [unsure.id, 0])
    assert.deepEqual(asked.suggested, [...jobIds.duplicate])
    const jobId = jobIds.duplicate[1]
    const { settled } = await app.post('/mail/settle', { messageId: unsure.id, jobId })
    assert.equal(settled, 'filed')
    const after = { ...moved, [jobId]: 'Rejected' }
    assert.deepEqual(await statuses(app), after)
    assert.deepEqual(await unsettled(app), waiting)
    return { moved: after }
  },
})

export const checksTheMailNow = pikkuScenarioStep<{ checkedAt: number }, { asked: boolean }>({
  name: 'checksTheMailNow',
  description: 'asks for a mail check now',
  virtualUser: true,
  default: async (_services, { checkedAt }, { scenarioStep }) => {
    await eventually('the next second', () => Date.now() >= checkedAt + 1000)
    await page(scenarioStep).post('/editor/events', { session: 'activity-tray', check: true })
    return { asked: true }
  },
})

export const seesTheLateMessage = pikkuScenarioStep<
  { moved: Statuses; notes: string[] },
  { moved: Statuses }
>({
  name: 'seesTheLateMessage',
  description: 'sees that only the late message was read, and what it moved',
  virtualUser: true,
  default: async (_services, { moved, notes }, { scenarioStep }) => {
    const { late } = mail
    assert.deepEqual(notes, [late.id], 'only the new one is read')
    const app = page(scenarioStep)
    const after = { ...moved, [jobIds.applied]: 'Rejected' }
    assert.deepEqual(await statuses(app), after)
    const shown = await news(app)
    assert.ok(shown.some(({ id, jobId }) => id === late.id && jobId === jobIds.applied))
    return { moved: after }
  },
})
