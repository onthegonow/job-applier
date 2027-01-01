import { createFileRoute } from '@tanstack/react-router'
import { AppShell } from '@/components/AppShell'
const focus =
  /^(?:(?:field|lead|change|mail|request|run|rule):[\w:/.%~+=@-]{1,400}|inbox|assistant|resume|roles|search|browser|ranking|branches|email|updates)$/
export const Route = createFileRoute('/app')({
  component: AppShell,
  ssr: false,
  validateSearch: (s: Record<string, unknown>): { jobId?: string; focus?: string } => ({
    ...((typeof s.jobId === 'string' || typeof s.jobId === 'number') &&
      /^(main|\d{1,32})$/.test(String(s.jobId)) && { jobId: String(s.jobId) }),
    // The item to land on, from the Needs-you list. Pages read it; an unknown one is dropped.
    ...(typeof s.focus === 'string' && focus.test(s.focus) && { focus: s.focus }),
  }),
})
