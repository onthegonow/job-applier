// Mail check and attribution: 39 messages of one mailbox, nearly all of them noise. The sender is
// often a job site or a no-reply address, and hardly ever the employer.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { MailItem } from '../../../../src/mail/mail.schemas.js'
import { saveMail } from '../../../../src/mail/mail-store.js'
import { day, jobIds, start } from './applications.js'

export const mailbox = 'person@example.org'
export const mailItem = (messageId: string, change: Partial<MailItem> = {}): MailItem =>
  MailItem.parse({
    ...{ messageId, threadId: 't-' + messageId, direction: 'received', sentAt: start },
    ...{ sender: 'Recruiter <recruiter@example.org>', subject: 'Synthetic subject' },
    ...{ kind: 'interview_requested', summary: 'Synthetic summary', jobId: null, candidates: [] },
    ...{ state: 'review', movesForward: 'no' },
    ...change,
  })

const senders = [
  'no-reply@letters.example',
  'jobalerts-noreply@social.example',
  'noreply@very-long-name-of-an-applicant-system.example',
  'team@shop.example',
]
const subjects = [
  'Ihre Bestellung ist unterwegs – heute noch',
  '“Product Manager”: 12 neue Jobs für Sie',
  'Your weekly digest',
  'Reminder: your subscription renews soon, and here is what changes in the plan from next month on',
]
/** Mail about an application. The first is from a job site and names no employer. */
export const jobMail = {
  accepted: mailItem('accepted-1', {
    ...{ sender: 'invitations@social.example', subject: 'Robin accepted your invitation' },
    ...{ kind: 'accepted', state: 'filed', jobId: jobIds.applied, movesForward: 'unclear' },
  }),
  unsure: mailItem('accepted-2', {
    ...{ sender: 'invitations@social.example', subject: 'Sam accepted your invitation' },
    ...{ kind: 'accepted', candidates: [jobIds.applied], movesForward: 'unclear' },
  }),
  scheduled: mailItem('scheduled-1', {
    ...{ sender: 'calendar@agency.example', subject: 'Confirmed: Product Lead conversation' },
    ...{ kind: 'interview_scheduled', state: 'filed', jobId: jobIds.interview },
    ...{ movesForward: 'yes', sentAt: start + 2 * day },
  }),
}
export const noise = Array.from({ length: 36 }, (_, i) =>
  mailItem('noise-' + i, {
    // Four of them answer an earlier message.
    threadId: 'thread-' + (i % 32),
    sentAt: start + i * 3_600_000,
    sender: senders[i % 4],
    subject: subjects[i % 4],
    ...{ kind: 'other', summary: 'Not about a job', state: 'dismissed', movesForward: 'unclear' },
  }),
)
export const seedMail = async (db: Kysely<DB>) => {
  await saveMail(db, mailbox, [...Object.values(jobMail), ...noise])
  await db
    .insertInto('jobApplierInbox')
    .values({ mailbox, cursorMs: start + 2 * day, lastAttempt: start + 2 * day })
    .execute()
}
