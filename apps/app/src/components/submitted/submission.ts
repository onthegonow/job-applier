import { desktop } from '@/lib/desktop'

export const readSubmission = (jobId: string) => desktop.post('/editor/submission', { jobId })
export type Submission = Awaited<ReturnType<typeof readSubmission>>
export type SavedComment = Submission['review']['comments']['resume']['open'][number]
