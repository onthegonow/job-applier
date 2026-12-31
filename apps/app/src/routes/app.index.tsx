import { createFileRoute } from '@tanstack/react-router'
import { healthFilter, type HealthFilter } from '@/lib/health'
import { Tracker } from '@/pages/Tracker'

const tabs = ['boards', 'stats', 'emails', 'health'] as const
type Tab = (typeof tabs)[number]
type Search = { tab?: Tab; focus?: string } & HealthFilter & { clinic?: string }
export const Route = createFileRoute('/app/')({
  component: Tracker,
  // `focus` names one item of a tab, as in `tab=emails&focus=mail:<messageId>`. `tab=health` also
  // keeps the filter of its list, and `clinic` opens the one with that domain.
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(tabs.includes(search.tab as Tab) && { tab: search.tab as Tab }),
    ...(typeof search.focus === 'string' && search.focus && { focus: search.focus }),
    ...(search.tab === 'health' && {
      ...healthFilter(search),
      ...(typeof search.clinic === 'string' && search.clinic && { clinic: search.clinic }),
    }),
  }),
})
