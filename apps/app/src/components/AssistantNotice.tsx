import { useQuery } from '@tanstack/react-query'
import type { FC } from 'react'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { assistantProblem, useAssistants, useAutomationRefusal } from '@/lib/provider'

/** Says why this page's work cannot start: no assistant is chosen. */
export const AssistantNotice: FC<{ feature?: string }> = () => {
  if (!useAutomationRefusal()) return null
  return (
    <p role="note" className="rounded-lg border bg-muted p-3 text-sm">
      {m.provider__chooseFirst()}
    </p>
  )
}

/** Says on every page what stops the assistant in use, since any work there depends on it. */
export function AssistantBanner() {
  const { data } = useAssistants()
  const preview = useQuery({
    queryKey: ['preview'],
    queryFn: () => desktop.post('/editor/preview', {}),
    staleTime: Infinity,
  })
  // A preview copy hands out no work, and says so itself.
  if (preview.data?.preview !== false) return null
  const assistant = data?.assistants.find(({ id }) => id === data.active)
  if (assistant?.state !== 'problem') return null
  return (
    <p role="alert" className="shrink-0 border-b bg-secondary px-3 py-2 text-center text-sm">
      {assistantProblem(assistant)}
    </p>
  )
}
