import { useQuery } from '@tanstack/react-query'
import { Link, useRouterState } from '@tanstack/react-router'
import type { FC } from 'react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useOnboarding } from '@/lib/onboarding'
import { assistantProblem, useAssistants, useAutomationRefusal } from '@/lib/provider'
import { useChange } from './settings/AssistantRow'

const OpenAssistant = () => (
  <Button asChild size="sm" variant="outline">
    <Link to="/app/settings" search={{ focus: 'assistant' }}>
      {m.settings__openSettings()}
    </Link>
  </Button>
)

/** Says why this page's work cannot start: no assistant is chosen. */
export const AssistantNotice: FC<{ feature?: string }> = () => {
  const refusal = useAutomationRefusal()
  const { data } = useOnboarding()
  const tracker = useRouterState({ select: (s) => s.location.pathname === '/app' })
  // The steps of a new person, on the tracker, ask for the choice themselves.
  if (!refusal || (tracker && data?.complete === false)) return null
  return (
    <div
      role="note"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted p-3 text-sm"
    >
      <p>{m.provider__chooseFirst()}</p>
      <OpenAssistant />
    </div>
  )
}

/** Says on every page what stops the assistant in use, since any work there depends on it. */
export function AssistantBanner() {
  const { data } = useAssistants()
  const change = useChange()
  const onboarding = useOnboarding().data
  const here = useRouterState({ select: (s) => s.location.pathname === '/app/settings' })
  const preview = useQuery({
    queryKey: ['preview'],
    queryFn: () => desktop.post('/editor/preview', {}),
    staleTime: Infinity,
  })
  // A preview copy hands out no work, and says so itself.
  if (preview.data?.preview !== false) return null
  // There the row itself says it.
  if (here || !data) return null
  const assistant = data.assistants.find(({ id }) => id === data.active)
  // The steps of a new person ask for the choice themselves.
  const unchosen = data.chosen === null && onboarding?.complete === true
  if (!unchosen && assistant?.state !== 'problem') return null
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 border-b bg-secondary px-3 py-2 text-sm"
    >
      <p>{unchosen || !assistant ? m.provider__chooseFirst() : assistantProblem(assistant)}</p>
      {/* What the person was told to do is tested here, where they read it. */}
      {assistant?.state === 'problem' && !unchosen && (
        <Button
          size="sm"
          aria-disabled={change.isPending}
          onClick={() => !change.isPending && change.mutate({ check: [assistant.id] })}
        >
          {m.provider__checkAgain()}
        </Button>
      )}
      <OpenAssistant />
    </div>
  )
}
