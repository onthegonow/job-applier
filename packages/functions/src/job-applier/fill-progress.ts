import { z } from 'zod'
import { FieldIssue, FieldReport, FillProgress } from './codex.schemas.js'
export type Progress = z.infer<typeof FillProgress>
export type Report = z.infer<typeof FieldReport>
export type Issue = z.infer<typeof FieldIssue>
export const idleWarningMs = 30_000

export function startProgress(numbers: number[], now = Date.now()): Progress {
  return {
    activityAt: now,
    fields: numbers.map((number, i) => ({
      number,
      state: i ? 'waiting' : 'filling',
      attempts: i ? 0 : 1,
    })),
  }
}

export function idleSeconds(progress: Progress, now = Date.now()) {
  return Math.max(0, Math.floor((now - progress.activityAt) / 1000))
}

export function pendingField(progress: Progress) {
  return progress.fields.find((f) => f.state === 'filling' || f.state === 'retrying')
}

// The tool receives one assignment at a time. Never advance on stale or duplicate reports.
export function recordField(progress: Progress, report: Report, now = Date.now()) {
  const field = pendingField(progress)
  if (!field || field.number !== report.number) throw Error('Unexpected field report')
  progress.activityAt = now
  if (report.state === 'error') {
    field.issue =
      field.issue === 'fileAccess' ? field.issue : (report.issue ?? field.issue ?? 'browser')
    if (field.issue !== 'fileAccess' && field.attempts < 3) {
      field.state = 'retrying'
      field.attempts++
      return
    }
  }
  if (report.state !== 'error') delete field.issue
  field.state = report.state
  const next = progress.fields.find((f) => f.state === 'waiting')
  if (next) {
    next.state = 'filling'
    next.attempts = 1
  }
}

export function verifiedPage(
  progress: Progress,
  required: number[],
  action: string,
  valid: boolean,
) {
  const done = progress.fields.filter((f) => f.state === 'filled' || f.state === 'existing')
  return (
    valid &&
    (action === 'submit' || action === 'next') &&
    progress.fields.length > 0 &&
    done.length === progress.fields.length &&
    required.every((n) => done.some((f) => f.number === n))
  )
}
