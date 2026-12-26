import { m } from '@/i18n/messages'
import { useAutomationRefusal } from '@/lib/provider'

/** Says why this page's work cannot start: no assistant is chosen. */
export function AssistantNotice(_: { feature?: string }) {
  if (!useAutomationRefusal()) return null
  return (
    <p role="note" className="rounded-lg border bg-muted p-3 text-sm">
      {m.provider__chooseFirst()}
    </p>
  )
}
