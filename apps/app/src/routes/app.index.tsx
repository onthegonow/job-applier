import { createFileRoute } from '@tanstack/react-router'
import { Tracker } from '@/pages/Tracker'
export const Route = createFileRoute('/app/')({
  component: Tracker,
  validateSearch: (search: Record<string, unknown>): { tab?: 'boards' | 'stats' } =>
    search.tab === 'boards' || search.tab === 'stats' ? { tab: search.tab } : {},
})
