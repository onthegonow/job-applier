// Mail check and attribution: 39 messages of one mailbox, nearly all of them noise. The sender is
// often a job site or a no-reply address, and hardly ever the employer.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { MailAnswer, MailDecision } from '../../../../src/mail/mail-decision.js'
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
  // The weeks before the tracker was filled, so none of it is news.
  await saveMail(db, mailbox, [...Object.values(jobMail), ...noise], { backfill: true })
  await db
    .insertInto('jobApplierInbox')
    .values({ mailbox, cursorMs: start + 2 * day, lastAttempt: start + 2 * day })
    .execute()
}

/** A message as it lies in the mailbox, with what an assistant decides after reading all of it. */
export type Email = {
  id: string
  at: number
  from: string
  subject: string
  body: string
  /** What differs from `decide`'s own reading. */
  decision?: Partial<MailDecision>
}
export const secret = 'We would like to discuss the Head of Product role.'
let serial = 0
export const email = (at: number, change: Partial<Email> = {}): Email => ({
  id: 'aaaaaaaaaa' + String(++serial).padStart(4, '0'),
  at,
  from: 'Alex <alex@agency.example>',
  subject: 'Quick chat Tuesday?',
  body: secret,
  ...change,
})

/** Decides from the whole text of each message, as an agent would. */
export const decide = (mail: Email): MailDecision => ({
  messageId: mail.id,
  threadId: 'bbbbbbbbbbbb',
  sentAt: new Date(mail.at).toISOString(),
  sender: mail.from,
  subject: mail.subject,
  direction: 'received',
  aboutJob: mail.body.includes(secret),
  kind: 'interview_requested',
  summary: 'A recruiter asks for a call.',
  jobId: '42',
  sure: true,
  otherJobs: [],
  matchQuote: secret,
  contact: null,
  movesForward: 'yes',
  movesForwardQuote: secret,
  ...mail.decision,
})
export const decideAll = (found: Email[], account = mailbox, more = false): MailAnswer => ({
  ...{ mailbox: account, complete: true, withheld: 0, more },
  read: found.map(({ id }) => id),
  decisions: found.map(decide),
})
/** Does what the task says with this mailbox: the window, the saved messages and the limit. */
export function readMailbox(prompt: string, mails: Email[], account?: string) {
  const [, from, to] = /window is from (\S+) to (\S+) /.exec(prompt)!
  const known: string[] = JSON.parse(/Saved message IDs: (.*)/.exec(prompt)![1])
  const left = mails
    .filter(({ at }) => at >= Date.parse(from) && at < Date.parse(to))
    .filter(({ id }) => !known.includes(id))
    .sort((a, b) => a.at - b.at)
  return decideAll(left.slice(0, 40), account, left.length > 40)
}

const hour = 3_600_000
/** Two days of mail for the filled tracker, and one message that Gmail lists late. */
export function newMail(now: number) {
  const about = (jobId: string | null, kind: MailDecision['kind'], quote: string) => ({
    ...{ aboutJob: true, jobId, kind, matchQuote: quote, movesForwardQuote: quote },
  })
  const planned = 'Tuesday at ten is fixed for your talk about the tools role in Berlin.'
  const offered = 'The team would like you to join them as Product Lead.'
  const closed = 'We chose somebody else for the workshop tools position.'
  const filled = 'The tools role in Berlin was filled this morning, so we will not meet.'
  return {
    old: email(now - 40 * hour, { subject: 'Read by the check before' }),
    // Neither the sender nor the subject names the employer.
    scheduled: email(now - 28 * hour, {
      ...{ from: 'Kim <kim.sample@post.example>', subject: 'Tuesday', body: planned },
      decision: {
        ...about(jobIds.applied, 'interview_scheduled', planned),
        summary: 'The interview is on Tuesday at ten.',
      },
    }),
    // It has all the words of an interview and is about none.
    newsletter: email(now - 27 * hour, {
      ...{ from: 'Jobs <no-reply@letters.example>', subject: 'Interview at Zorblatt Tools?' },
      body: 'Ten tips for your next interview, and offers of the week.',
      decision: { kind: 'other', jobId: null, sure: false, summary: 'A newsletter of tips.' },
    }),
    offer: email(now - 3 * hour, {
      ...{ from: 'no-reply@very-long-name-of-an-applicant-system.example' },
      ...{ subject: 'An update for you', body: offered },
      decision: { ...about(jobIds.interview, 'offer', offered), summary: 'They make an offer.' },
    }),
    // Two postings fit, so only the person can say.
    unsure: email(now - 2 * hour, {
      ...{ from: 'People team <people@agency.example>', subject: 'Your application', body: closed },
      decision: {
        ...about(jobIds.duplicate[0], 'rejection', closed),
        ...{ sure: false, otherJobs: [jobIds.duplicate[1]], movesForward: 'no' },
        summary: 'They chose somebody else.',
      },
    }),
    late: email(now - hour / 2, {
      ...{ from: 'Kim <kim.sample@post.example>', subject: 'Re: Tuesday', body: filled },
      decision: {
        ...about(jobIds.applied, 'rejection', filled),
        ...{ movesForward: 'no', summary: 'The role was filled.' },
      },
    }),
  }
}
