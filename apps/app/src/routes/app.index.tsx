import { createFileRoute } from '@tanstack/react-router'
import { Tracker } from '@/pages/Tracker'

const tabs = ['boards', 'stats', 'emails'] as const
type Tab = (typeof tabs)[number]
export const Route = createFileRoute('/app/')({
  component: Tracker,
  // `focus` names one item of a tab, as in `tab=emails&focus=mail:<messageId>`.
  validateSearch: (search: Record<string, unknown>): { tab?: Tab; focus?: string } => ({
    ...(tabs.includes(search.tab as Tab) && { tab: search.tab as Tab }),
    ...(typeof search.focus === 'string' && search.focus && { focus: search.focus }),
  }),
})
