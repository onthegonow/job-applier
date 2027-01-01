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
export type Status = z.infer<typeof Status>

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

/**
 * Whether a review that finds the job out of scope may still archive it. A job that was ever
 * archived has `hiddenFromTracker` set, so one that the person restored is left alone.
 */
export const undecided = (state: {
  status: string
  applied: string
  selected: boolean
  hiddenFromTracker?: boolean
}) =>
  state.status === 'New' &&
  !state.applied &&
  !state.selected &&
  state.hiddenFromTracker === undefined

/** Statuses an application is at or past once an employer has answered or it has ended. */
const answered = (status: string) =>
  interviewing.includes(status) || status === 'Rejected' || status === 'Closed'

/** Nothing is left to do for a job in these statuses, and an applied one has had its turn. */
export const hasEnded = (status: string) => ['Applied', 'Rejected', 'Closed'].includes(status)

type Decided = {
  status: string
  statusSetAt?: number
  /** The last status that did not come from mail. Mail is replayed over it. */
  baseline?: { status: string; at?: number }
}

/** For a row written for the first time: mail older than an answered status cannot move it. */
export function startBaseline(state: Decided, now: number) {
  const at = answered(state.status) ? now : undefined
  state.statusSetAt = at
  state.baseline = { status: state.status, at }
}

/**
 * A receipt or a confirmed submission. It adds no time limit of its own: a
 * recruiter's earlier mail counts the same whether it was read before or after.
 */
export function markSubmitted(state: Decided) {
  const baseline = state.baseline ?? { status: state.status, at: state.statusSetAt }
  state.baseline = answered(baseline.status) ? baseline : { ...baseline, status: 'Applied' }
  if (answered(state.status)) return
  state.status = 'Applied'
  state.statusSetAt = baseline.at
}
