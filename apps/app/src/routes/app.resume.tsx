import { createFileRoute } from '@tanstack/react-router'
import { ResumeReview, useResumeReading } from '@/components/ResumeReview'
import { Requires } from '@/components/SetupNotice'
import { HomePage } from '@/pages/HomePage'

function ResumePage() {
  const { data } = useResumeReading()
  // The review takes the page, so that nobody edits a résumé that is about to be replaced.
  const reviewing = data?.state === 'review'
  return (
    <>
      <ResumeReview />
      {!reviewing && (
        <Requires needs={['resume']} quiet={!!data && !['none', 'ready'].includes(data.state)}>
          <HomePage />
        </Requires>
      )}
    </>
  )
}

export const Route = createFileRoute('/app/resume')({
  // `fork` is a résumé for a kind of role, which opens beside no job: jobId is then `main`.
  validateSearch: (s: Record<string, unknown>): { review?: 'eu' | 'us'; fork?: string } => ({
    ...((s.review === 'eu' || s.review === 'us') && { review: s.review }),
    ...(typeof s.fork === 'string' && /^[\w-]{1,100}$/.test(s.fork) && { fork: s.fork }),
  }),
  component: ResumePage,
})
