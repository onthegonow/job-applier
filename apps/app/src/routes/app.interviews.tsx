import { createFileRoute } from '@tanstack/react-router'
import { Interviews } from '@/pages/Interviews'

// `focus=reply:<id>` lands on one prepared reply, `focus=prep:<jobId>` on that role's prep sheet.
type Search = { interviewId?: string; show?: 'questions' | 'requirements'; focus?: string }
export const Route = createFileRoute('/app/interviews')({
  component: Interviews,
  validateSearch: ({ interviewId, show, focus }: Record<string, unknown>): Search => ({
    ...(typeof interviewId === 'string' && { interviewId }),
    ...((show === 'questions' || show === 'requirements') && { show }),
    ...(typeof focus === 'string' && /^(reply|prep):/.test(focus) && { focus }),
  }),
})
