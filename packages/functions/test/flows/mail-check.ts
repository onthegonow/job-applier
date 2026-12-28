// Mail check: the app's schedule has the assistant read all new mail and decide what each message
// is about. Statuses move, the news shows, and what the assistant is unsure of waits for the person.
import assert from 'node:assert/strict'
import { jobIds, jobs as seeded } from '../lib/fixtures/areas/applications.js'
import { mailbox, newMail, readMailbox } from '../lib/fixtures/areas/mail.js'
import type { Flow } from './runner.js'

const hour = 3_600_000
const now = Date.now()
const { late, ...sent } = newMail(now)
const lastCheck = now - 30 * hour

export const mailCheck: Flow = {
  name: 'mail-check',
  title: 'New mail is read and moves the applications it is about',
  async prepare({ put, seed }) {
    const settings = { mailbox, enabled: true, scanIntervalHours: 8 }
    put('app/local/inbox-settings.json', JSON.stringify(settings))
    await seed((db) =>
      db
        .updateTable('jobApplierInbox')
        .set({ cursorMs: lastCheck, lastAttempt: lastCheck })
        .where('mailbox', '=', mailbox)
        .execute(),
    )
  },
  async run({ api, assistant, schedule, step, until }) {
    const inbox = Object.values(sent)
    const read: string[] = []
    assistant.on({
      name: 'read mail',
      kind: 'connector.gmail.read',
      when: /Decide which job application each email is about/,
      answer: ({ prompt }) => {
        const answer = readMailbox(prompt, inbox)
        read.push(...answer.read)
        return answer
      },
    })
    // Without the posting that the app itself takes in from the data folder, after it starts.
    const statuses = async () => {
      const { jobs } = await api.post('/editor/tracker', {})
      const known = jobs.filter(({ id }) => seeded.some((job) => job.id === id))
      return Object.fromEntries(known.map(({ id, status }) => [id, status]))
    }
    /** What the activity list shows as news, without mail of the seeded weeks before. */
    const news = async () =>
      (await api.post('/editor/actions', {})).done
        .filter(({ url }) => url)
        .map(({ jobId, kind, summary, url }) => ({
          jobId,
          kind,
          summary,
          id: url!.split('/').at(-1),
        }))
    const checked = (since: number) =>
      until('the mail check to end', async () => {
        const { working, mail } = await api.post('/editor/actions', {})
        return mail.lastCheck > since && !working.some(({ kind }) => kind === 'mailCheck') && mail
      })
    const before = await statuses()
    const waiting = (await api.post('/mail/review', {})).mail.map(({ messageId }) => messageId)

    const { lastCheck: first } = await step('the scheduled check', async () => {
      await schedule('pollInbox')
      return checked(now - 2 * hour)
    })
    // Every message since the last check, whoever sent it, and none from before.
    const { scheduled, newsletter, offer, unsure } = sent
    assert.deepEqual(
      read,
      [scheduled, newsletter, offer, unsure].map(({ id }) => id),
    )
    const moved: Record<string, string> = {
      ...before,
      [jobIds.applied]: 'Interview Scheduled',
      [jobIds.interview]: 'Offer',
    }
    await step('read back what moved', async () => {
      assert.deepEqual(await statuses(), moved)
      // News is what the check just read, also when it was sent more than a day ago.
      const shown = [
        { ...scheduled, jobId: jobIds.applied },
        { ...offer, jobId: jobIds.interview },
        { ...unsure, jobId: null },
      ].map(({ id, jobId, decision }) => {
        return { jobId, kind: decision!.kind, summary: decision!.summary, id }
      })
      assert.deepEqual(await news(), shown)
    })

    await step('the person files the unsure message', async () => {
      const { mail } = await api.post('/mail/review', {})
      const [asked, ...rest] = mail.filter(({ messageId }) => !waiting.includes(messageId))
      assert.deepEqual([asked.messageId, rest.length], [unsure.id, 0])
      assert.deepEqual(asked.suggested, [...jobIds.duplicate])
      const jobId = jobIds.duplicate[1]
      const { settled } = await api.post('/mail/settle', { messageId: unsure.id, jobId })
      assert.equal(settled, 'filed')
      moved[jobId] = 'Rejected'
      assert.deepEqual(await statuses(), moved)
      const after = (await api.post('/mail/review', {})).mail.map(({ messageId }) => messageId)
      assert.deepEqual(after, waiting)
    })

    await step('a message that Gmail lists late', async () => {
      inbox.push(late)
      const already = read.length
      // Nothing is due, so the schedule asks nothing. The person's own button does.
      await schedule('pollInbox')
      assert.equal(await assistant.work(), 0)
      await until('the next second', async () => Date.now() >= first + 1000)
      await api.post('/editor/events', { session: 'activity-tray', check: true })
      await checked(first)
      assert.deepEqual(read.slice(already), [late.id], 'only the new one is read')
      assert.deepEqual(await statuses(), { ...moved, [jobIds.applied]: 'Rejected' })
      assert.ok((await news()).some(({ id, jobId }) => id === late.id && jobId === jobIds.applied))
    })
  },
}
