import { createFileRoute } from '@tanstack/react-router'
import { Preferences } from '@/pages/Preferences'

type Search = { fork?: string; review?: 'eu' | 'us'; study?: string }
export const Route = createFileRoute('/app/rules')({
  // Where the page was opened from. A résumé gives its `jobId`, which the parent route checks, with
  // the `fork` and `review` of its own address. Analyze LI Profile gives its `study`.
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(typeof s.fork === 'string' && /^[\w-]{1,100}$/.test(s.fork) && { fork: s.fork }),
    ...((s.review === 'eu' || s.review === 'us') && { review: s.review }),
    ...(typeof s.study === 'string' && s.study && { study: s.study }),
  }),
  component: Preferences,
})
