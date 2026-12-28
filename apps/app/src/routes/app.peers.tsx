import { createFileRoute } from '@tanstack/react-router'
// A placeholder until the Role examples page is built.
export const Route = createFileRoute('/app/peers')({
  component: () => <main />,
  validateSearch: (s: Record<string, unknown>): { study?: string; role?: string } => ({
    ...(typeof s.study === 'string' && { study: s.study }),
    ...(typeof s.role === 'string' && { role: s.role }),
  }),
})
