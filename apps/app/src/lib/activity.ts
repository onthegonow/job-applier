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

type EntryState = 'running' | 'queued' | 'blocked' | 'stalled' | 'ready' | 'last'
type Update = { kind: string; summary: string; jobId: string | null; url: string | null }
export type ActivityState = 'idle' | 'working' | 'arrived' | 'needs'

/** Failures and emails without a matching job wait for a decision. Other updates are news. */
export function updateNeedsYou({ kind, summary, jobId, url }: Update) {
  return /(Failure|Warning)$/.test(kind) || summary.endsWith(' · failed') || (!jobId && !!url)
}

/** The tray's one state. The first entry is already the most urgent one. */
export function activityState(
  first: EntryState | undefined,
  updates: Update[],
  problem: boolean,
): ActivityState {
  if (problem || first === 'stalled' || first === 'blocked' || first === 'ready') return 'needs'
  if (updates.some(updateNeedsYou)) return 'needs'
  if (first === 'running' || first === 'queued') return 'working'
  return updates.length ? 'arrived' : 'idle'
}
