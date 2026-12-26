import { createFileRoute } from '@tanstack/react-router'
import { Interviews } from '@/pages/Interviews'

type Search = { interviewId?: string; show?: 'questions' | 'requirements' }
export const Route = createFileRoute('/app/interviews')({
  component: Interviews,
  validateSearch: ({ interviewId, show }: Record<string, unknown>): Search => ({
    ...(typeof interviewId === 'string' && { interviewId }),
    ...((show === 'questions' || show === 'requirements') && { show }),
  }),
})
