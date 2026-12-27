import { createFileRoute } from '@tanstack/react-router'
import { Interviews } from '@/pages/Interviews'

// `focus=reply:<id>` lands on one prepared reply.
type Search = { interviewId?: string; show?: 'questions' | 'requirements'; focus?: string }
export const Route = createFileRoute('/app/interviews')({
  component: Interviews,
  validateSearch: ({ interviewId, show, focus }: Record<string, unknown>): Search => ({
    ...(typeof interviewId === 'string' && { interviewId }),
    ...((show === 'questions' || show === 'requirements') && { show }),
    ...(typeof focus === 'string' && focus.startsWith('reply:') && { focus }),
  }),
})
