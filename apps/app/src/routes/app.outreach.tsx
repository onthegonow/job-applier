import { createFileRoute } from '@tanstack/react-router'
import { healthFilter, type HealthFilter } from '@/lib/health'
import { Outreach } from '@/pages/Outreach'

type Search = { focus?: string } & HealthFilter & { track?: 'health'; clinic?: string }
export const Route = createFileRoute('/app/outreach')({
  // `focus=lead:<profile>` lands on one lead. `track=health` shows the clinics, with their filter,
  // and `clinic` opens the one with that domain.
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(typeof s.focus === 'string' && s.focus.startsWith('lead:') && { focus: s.focus }),
    ...(s.track === 'health' && {
      track: s.track,
      ...healthFilter(s),
      ...(typeof s.clinic === 'string' && s.clinic && { clinic: s.clinic }),
    }),
  }),
  component: Outreach,
})
