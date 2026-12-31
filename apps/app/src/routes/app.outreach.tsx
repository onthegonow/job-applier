import { createFileRoute } from '@tanstack/react-router'
import { Outreach } from '@/pages/Outreach'
export const Route = createFileRoute('/app/outreach')({
  // `focus=lead:<profile>` lands on one lead.
  validateSearch: (s: Record<string, unknown>): { focus?: string } =>
    typeof s.focus === 'string' && s.focus.startsWith('lead:') ? { focus: s.focus } : {},
  component: Outreach,
})
