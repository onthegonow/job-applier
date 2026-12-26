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
