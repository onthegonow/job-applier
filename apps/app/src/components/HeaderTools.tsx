import { Link, useRouterState } from '@tanstack/react-router'
import { Bug, CircleAlert, Download, Menu, Settings } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@project/blocks/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@project/blocks/ui/tooltip'
import { m } from '@/i18n/messages'
import { PendingSaveContext } from '@/lib/desktop'
import { useAssistants } from '@/lib/provider'
import { reportUnsaved, useUpdates } from '@/lib/updates'
import { BugReport } from './BugReport'

/**
 * The end of the header: an update that is ready, Report a bug and Settings, each an icon. Below
 * 640 px they no longer fit beside a job, and are one small menu. Settings says so when the
 * assistant in use needs the person.
 */
export function HeaderTools() {
  const { data } = useAssistants()
  const { show, latest } = useUpdates()
  const unsaved = useContext(PendingSaveContext)
  useEffect(() => {
    reportUnsaved(unsaved)
    return () => reportUnsaved(false)
  }, [unsaved])
  const here = useRouterState({ select: (s) => s.location.pathname === '/app/settings' })
  const [reporting, report] = useState(false)
  // The dialog gives the focus back to whichever of the two is on screen.
  const wide = useRef<HTMLButtonElement>(null)
  const narrow = useRef<HTMLButtonElement>(null)
  const attention = !!data?.chosen && (data.next === 'fix' || data.next === 'install')
  const settings = attention ? m.provider__settingsAttention() : m.provider__settings()
  const update =
    show && (latest ? m.update__availableVersion({ version: latest }) : m.update__available())
  return (
    <>
      <div className="flex items-center gap-1 max-sm:hidden">
        {update && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild size="icon-sm" variant="secondary">
                <Link to="/app/settings" search={{ focus: 'updates' }} aria-label={update}>
                  <Download aria-hidden />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{update}</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={wide}
              size="icon-sm"
              variant="ghost"
              aria-label={m.bug__open()}
              onClick={() => report(true)}
            >
              <Bug aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{m.bug__open()}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              asChild
              size="icon-sm"
              variant={here ? 'default' : attention ? 'secondary' : 'ghost'}
            >
              <Link
                to="/app/settings"
                search={attention ? { focus: 'assistant' } : {}}
                aria-label={settings}
                aria-current={here ? 'page' : undefined}
              >
                {attention ? <CircleAlert aria-hidden /> : <Settings aria-hidden />}
              </Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{settings}</TooltipContent>
        </Tooltip>
      </div>
      <div className="sm:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={narrow}
              size="icon-sm"
              variant={here || attention || update ? 'secondary' : 'ghost'}
              aria-label={update ? m.nav__moreUpdate() : m.nav__more()}
            >
              {attention ? (
                <CircleAlert aria-hidden />
              ) : update ? (
                <Download aria-hidden />
              ) : (
                <Menu aria-hidden />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {update && (
              <DropdownMenuItem asChild>
                <Link to="/app/settings" search={{ focus: 'updates' }}>
                  <Download aria-hidden />
                  {update}
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => report(true)}>
              <Bug aria-hidden />
              {m.bug__open()}
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link
                to="/app/settings"
                search={attention ? { focus: 'assistant' } : {}}
                aria-current={here ? 'page' : undefined}
              >
                {attention ? <CircleAlert aria-hidden /> : <Settings aria-hidden />}
                {settings}
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <BugReport
        open={reporting}
        onOpenChange={report}
        onClosed={() => (wide.current?.offsetParent ? wide : narrow).current?.focus()}
      />
    </>
  )
}
