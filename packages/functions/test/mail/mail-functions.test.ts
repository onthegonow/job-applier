import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  listMailToSettle,
  MailToSettle,
  settleMail,
} from '../../src/functions/mail/mail.function.js'
import { jobApplierPaths, writeJson } from '../../src/job-applier/storage.js'
import { saveMail } from '../../src/mail/mail-store.js'
import { MailItem } from '../../src/mail/mail.schemas.js'
import { appDatabase } from '../lib/fixtures/synthetic.js'

const mailbox = 'test@example.org'
const application = {
  completed: [],
  status: 'Applied',
  applied: '2019-12-01',
  selected: false,
  notes: '',
  lead: '',
  profile: '',
  message: '',
  requests: [],
  lastAction: '',
}
const waiting = (messageId: string, sentAt: number, change: Partial<MailItem> = {}) =>
  MailItem.parse({
    messageId,
    threadId: 't-' + messageId,
    direction: 'received',
    sentAt: Date.UTC(2020, 0, sentAt),
    sender: 'Recruiter <recruiter@example.org>',
    subject: 'Synthetic subject',
    kind: 'interview_requested',
    summary: 'Synthetic summary',
    jobId: null,
    candidates: [],
    state: 'review',
    movesForward: 'no',
    ...change,
  })

void test('the person accepts, re-files or dismisses waiting mail, and a settled one stays settled', async (t) => {
  const db = await appDatabase(t)
  const services = { kysely: db } as never
  const wire = {} as never
  const waitingMail = async () =>
    MailToSettle.parse(await listMailToSettle.func(services, {}, wire)).mail
  const list = async () => (await waitingMail()).map((each) => each.messageId)
  const settle = (messageId: string, jobId: string | null) =>
    settleMail.func(services, { messageId, jobId }, wire)
  const row = (messageId: string) =>
    db
      .selectFrom('jobApplierMail')
      .select(['jobId', 'state', 'filedBy'])
      .where('messageId', '=', messageId)
      .executeTakeFirstOrThrow()
  const status = async (jobId: string) =>
    JSON.parse(
      (
        await db
          .selectFrom('jobApplierApplications')
          .select('dataJson')
          .where('jobId', '=', jobId)
          .executeTakeFirstOrThrow()
      ).dataJson,
    ).status

  for (const jobId of ['1', '2'])
    await db
      .insertInto('jobApplierApplications')
      .values({ jobId, version: 1, dataJson: JSON.stringify(application) })
      .execute()
  await saveMail(db, mailbox, [
    waiting('accept', 3, { jobId: '1', candidates: ['1', '2'] }),
    waiting('refile', 1, { candidates: ['2'], movesForward: 'yes' }),
    waiting('dismiss', 2),
    waiting('filed', 4, { state: 'filed', jobId: '2', kind: 'receipt' }),
  ])
  await saveMail(db, 'other@example.org', [waiting('elsewhere', 5)])

  // Without a mailbox nothing is listed and nothing can be settled.
  assert.deepEqual(await list(), [])
  await assert.rejects(settle('accept', '1'), { name: 'NotFoundError' })
  writeJson(join(jobApplierPaths().local, 'inbox-settings.json'), { mailbox })

  // Mail that moves an application forward leads, then the newest. Filed mail and other
  // mailboxes stay out.
  const mail = await waitingMail()
  assert.deepEqual(
    mail.map((each) => [each.messageId, each.suggested]),
    [
      ['refile', ['2']],
      ['accept', ['1', '2']],
      ['dismiss', []],
    ],
  )
  assert.ok(mail[0].url.endsWith('#all/refile'))

  assert.deepEqual(await settle('accept', '1'), { settled: 'filed' })
  assert.deepEqual(await row('accept'), { jobId: '1', state: 'filed', filedBy: 'person' })
  assert.equal(await status('1'), 'Interview Requested')

  // An application the assistant did not suggest.
  assert.deepEqual(await settle('refile', '1'), { settled: 'filed' })
  assert.equal((await row('refile')).jobId, '1')

  assert.deepEqual(await settle('dismiss', null), { settled: 'dismissed' })
  assert.deepEqual(await row('dismiss'), { jobId: null, state: 'dismissed', filedBy: 'person' })

  // A second answer, as from a stale window, changes nothing.
  assert.deepEqual(await settle('accept', '2'), { settled: 'already' })
  assert.deepEqual(await settle('dismiss', '2'), { settled: 'already' })
  assert.equal((await row('accept')).jobId, '1')
  assert.equal((await row('dismiss')).state, 'dismissed')

  await assert.rejects(settle('elsewhere', '1'), { name: 'NotFoundError' })
  assert.equal((await row('elsewhere')).state, 'review')
  assert.deepEqual(await list(), [])
})
