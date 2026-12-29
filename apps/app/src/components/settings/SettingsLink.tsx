import { Link, useRouterState } from '@tanstack/react-router'
import { CircleAlert, Settings } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { useAssistants } from '@/lib/provider'

/** Settings in the header. It says so when the assistant in use needs the person. */
export function SettingsLink() {
  const { data } = useAssistants()
  const here = useRouterState({ select: (s) => s.location.pathname === '/app/settings' })
  const attention = !!data?.chosen && (data.next === 'fix' || data.next === 'install')
  return (
    <Button asChild size="sm" variant={here ? 'default' : attention ? 'secondary' : 'ghost'}>
      <Link
        to="/app/settings"
        search={attention ? { focus: 'assistant' } : {}}
        aria-current={here ? 'page' : undefined}
        aria-label={attention ? m.provider__settingsAttention() : m.provider__settings()}
        title={m.provider__settings()}
      >
        {attention ? <CircleAlert aria-hidden /> : <Settings aria-hidden />}
        <span className="hidden md:inline">{m.provider__settings()}</span>
      </Link>
    </Button>
  )
}
