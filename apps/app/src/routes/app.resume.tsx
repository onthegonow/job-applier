import { createFileRoute } from '@tanstack/react-router'
import { HomePage } from '@/pages/HomePage'
export const Route = createFileRoute('/app/resume')({
  validateSearch: (s: Record<string, unknown>): { review?: 'eu' | 'us' } =>
    s.review === 'eu' || s.review === 'us' ? { review: s.review } : {},
  component: HomePage,
})
