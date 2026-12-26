import { z } from 'zod'

export const Status = z.enum([
  'New',
  'In review',
  'Applied',
  'Interview Requested',
  'Interview Scheduled',
  'Interview Complete',
  'Offer',
  'Negotiating',
  'Rejected',
  'Closed',
])

/** 'Interviewing' was stored before the interview stages were split. */
export const interviewing: readonly string[] = [
  'Interview Requested',
  'Interview Scheduled',
  'Interview Complete',
  'Offer',
  'Negotiating',
  'Interviewing',
]

// The picker used to store the label of the "In review" stage.
const stage = (status: string) =>
  status === 'Preparing' || status === 'In Review' ? 'In review' : status

export const inProgress = (status: string) =>
  stage(status) === 'In review' || interviewing.includes(status)

export function statusChoices(current: string, submitted: boolean) {
  const value = stage(current)
  const choices: string[] = Status.options.filter(
    (status) => !submitted || (status !== 'New' && status !== 'In review'),
  )
  if (!choices.includes(value)) choices.push(value)
  return { value, choices }
}

// Where each kind of email takes an application, and the statuses it may take it from.
const started = ['New', 'In review', 'Applied']
const requested = ['Interview Requested', 'Interviewing']
const before = [...started, 'Interview Complete']
const moves = {
  interview_requested: { to: 'Interview Requested', from: [...before, 'Interviewing'] },
  interview_scheduled: { to: 'Interview Scheduled', from: [...before, ...requested] },
  interview_cancelled: { to: 'Interview Requested', from: ['Interview Scheduled'] },
  offer: { to: 'Offer', from: [...before, ...requested, 'Interview Scheduled'] },
  rejection: { to: 'Rejected', from: [...started, ...interviewing] },
}

/** The status an email moves an application to, or null when it changes nothing. */
export const statusFromMail = (
  current: { status: string; statusSetAt?: number },
  mail: { kind: keyof typeof moves; at: number },
): string | null => {
  const status = stage(current.status)
  if (
    current.statusSetAt === undefined ? !started.includes(status) : mail.at <= current.statusSetAt
  )
    return null
  const move = moves[mail.kind]
  return move.from.includes(status) && move.to !== status ? move.to : null
}
