import { createFileRoute } from '@tanstack/react-router'
import { AppShell } from '@/components/AppShell'
export const Route = createFileRoute('/app')({
  component: AppShell,
  ssr: false,
  validateSearch: (s: Record<string, unknown>): { jobId?: string } =>
    (typeof s.jobId === 'string' || typeof s.jobId === 'number') &&
    /^(main|\d{1,32})$/.test(String(s.jobId))
      ? { jobId: String(s.jobId) }
      : {},
})
