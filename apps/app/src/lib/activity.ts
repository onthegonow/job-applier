import type { Job } from './tracker'
import type { Status } from '../components/editor/CodexStatus'

export function readyToSubmit(job: Pick<Job, 'requests' | 'applied' | 'status' | 'lastAction'>) {
  return (
    !job.requests.length &&
    !job.applied &&
    job.status !== 'Applied' &&
    /^ready to submit\s*[-–—]\s*form complete\.?$/i.test(job.lastAction.trim())
  )
}

export function browserProgress(run: Status['data']) {
  const fields = run?.progress?.fields ?? []
  const current = fields.find((f) => f.state === 'filling' || f.state === 'retrying')
  const done = fields.filter((f) => f.state === 'filled' || f.state === 'existing').length
  return {
    current,
    done,
    total: fields.length,
    stalled: run?.state === 'running' && (run.idleSeconds ?? 0) >= 30,
  }
}

export type ActivityState = 'idle' | 'working' | 'arrived' | 'needs'

/**
 * The tray's one state. Only the Needs-you list asks for the person. A feed that could not be
 * read says nothing about work, so it is unknown and never idle.
 */
export function activityState(tray: {
  needs: number
  working: number
  updates: number
  problem: boolean
}): ActivityState | 'unknown' {
  if (tray.needs) return 'needs'
  if (tray.problem) return 'unknown'
  if (tray.working) return 'working'
  return tray.updates ? 'arrived' : 'idle'
}

/** Percent done. None until the work has started and has parts to count. */
export function percentDone(work: {
  state: string
  progress: { done: number; total: number } | null
}) {
  const started = work.state === 'running' || work.state === 'blocked'
  if (!started || !work.progress?.total) return null
  return Math.floor((100 * work.progress.done) / work.progress.total)
}

type Target = {
  route: string
  jobId: string | null
  focus?: string | null
  tab?: string | null
}

/** Where an item opens: the screen, the job and the item itself. */
export function itemLink<T extends Target>({ route, jobId, focus, tab }: T) {
  return {
    to: route as T['route'],
    search: {
      ...(jobId && { jobId }),
      // A study has its own search value, because its page can also be opened without the list.
      ...(focus && (focus.startsWith('study:') ? { study: focus.slice(6) } : { focus })),
      ...(tab && { tab }),
    },
  }
}

/**
 * One group for each opportunity, in the order of its most urgent item. Items keep the list's
 * order within a group. Items without a job share one group.
 */
export function byOpportunity<T extends { jobId: string | null }>(items: T[]) {
  const groups = new Map<string | null, T[]>()
  for (const item of items) groups.set(item.jobId, [...(groups.get(item.jobId) ?? []), item])
  return [...groups].map(([jobId, rows]) => ({ jobId, items: rows }))
}

const pages = {
  '/app/outreach': [
    'message',
    'invitation',
    'accepted',
    'linkedinReply',
    'outreachFailure',
    'lead',
    'linkedinOutreach',
  ],
  '/app/forms': ['capture', 'fill'],
  '/app/resume': ['generateReviewedDocument', 'review', 'extractRequirements'],
  '/app/letters': ['refreshLetterPdf'],
  '/app/workflows': ['reviewApplication', 'discoverOpportunities'],
} as const
export type UpdatePage = keyof typeof pages | '/app'

/** The page a piece of news is about. Mail and anything unknown opens the tracker. */
export function updatePage(kind: string): UpdatePage {
  // A browser request's own workflow.
  if (kind.startsWith('dispatch')) return '/app/forms'
  for (const [page, kinds] of Object.entries(pages))
    if ((kinds as readonly string[]).includes(kind)) return page as UpdatePage
  return '/app'
}

/** How a workflow ended, when the news is only its code name and status. */
export function workflowOutcome(summary: string) {
  const status = /^\w+ · (completed|failed|cancelled)$/.exec(summary)?.[1]
  return status as 'completed' | 'failed' | 'cancelled' | undefined
}

/** News the app recorded in the last 24 hours, however old the email itself is. */
export const recent = <T extends { recordedAt: number }>(updates: T[], now = Date.now()) =>
  updates.filter((update) => now - update.recordedAt < 24 * 3600_000)

/** An item's age in the largest whole unit. */
export function age(since: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000))
  if (minutes < 60) return { unit: 'minutes', count: minutes } as const
  if (minutes < 60 * 24) return { unit: 'hours', count: Math.floor(minutes / 60) } as const
  return { unit: 'days', count: Math.floor(minutes / (60 * 24)) } as const
}
