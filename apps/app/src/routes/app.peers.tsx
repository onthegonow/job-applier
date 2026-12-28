import { createFileRoute } from '@tanstack/react-router'
import { RoleExamples } from '@/pages/RoleExamples'

export const Route = createFileRoute('/app/peers')({
  // `study` opens one study, and `role` fills in the role of a new one.
  validateSearch: (s: Record<string, unknown>): { study?: string; role?: string } => ({
    ...(typeof s.study === 'string' && s.study && { study: s.study }),
    ...(typeof s.role === 'string' && s.role.trim() && { role: s.role.trim() }),
  }),
  component: RoleExamples,
})
