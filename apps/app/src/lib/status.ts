import type { I18nString } from '@pikku/react'
import { asI18n, m } from '@/i18n/messages'
import type { Status } from '../../../../packages/functions/src/job-applier/application-status'

const labels = {
  New: m.flow__new,
  'In review': m.flow__inReview,
  Applied: m.flow__applied,
  'Interview Requested': m.flow__interviewRequested,
  'Interview Scheduled': m.flow__interviewScheduled,
  'Interview Complete': m.flow__interviewComplete,
  Offer: m.flow__offer,
  Negotiating: m.flow__negotiating,
  Rejected: m.flow__rejected,
  Closed: m.flow__closed,
} satisfies Record<Status, () => I18nString>
const known: Record<string, (() => I18nString) | undefined> = {
  ...labels,
  // What older versions stored for a job.
  'In Review': m.flow__inReview,
  Preparing: m.flow__inReview,
  Interviewing: m.flow__interview,
}
/** A status this list does not know came from an imported sheet, so it is shown as stored. */
export const statusLabel = (status: string): I18nString => known[status]?.() ?? asI18n(status)
