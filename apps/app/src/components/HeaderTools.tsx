import { Link, useRouterState } from '@tanstack/react-router'
import { Bug, CircleAlert, Download, LoaderCircle, Menu, Puzzle, Settings } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@project/blocks/ui/dropdown-menu'
import { Toaster, toast } from '@project/blocks/ui/sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@project/blocks/ui/tooltip'
import { m } from '@/i18n/messages'
import { PendingSaveContext } from '@/lib/desktop'
import { whatFailed } from '@/lib/preview'
import { afterPluginUpdate, outdatedPlugin, useAssistants } from '@/lib/provider'
import { reportUnsaved, useUpdates } from '@/lib/updates'
import { BugReport } from './BugReport'
import { useChange } from './settings/AssistantRow'

const notice = 'plugin-update'

/** The update of the assistant's plugin, as Settings does it, or null while there is none. */
function usePluginUpdate() {
  const { data } = useAssistants()
  const { mutate, isPending } = useChange()
  const assistant = data && outdatedPlugin(data)
  if (!assistant) return null
  const { id, name } = assistant
  const label = isPending
    ? m.provider__toolsUpdating({ name })
    : m.provider__toolsUpdateIn({ name })
  const tell = { id: notice, toasterId: notice, duration: 20_000 }
  const start = (after?: () => void) => {
    if (isPending) return
    mutate(
      { connect: id },
      {
        onSuccess: (setup) => {
          if (!setup) return
          toast(afterPluginUpdate(setup, id), tell)
          after?.()
        },
        onError: (error) => toast.error(whatFailed(error, m.settings__assistantFailed()), tell),
      },
    )
  }
  return { label, isPending, start }
}

/**
 * The end of the header: an update of the app or of the plugin, Report a bug and Settings, each an
 * icon. On a narrow window they no longer fit beside a job, and are one small menu. Settings says so when
 * the assistant in use needs the person.
 */
export function HeaderTools() {
  const { data } = useAssistants()
  const { show, latest } = useUpdates()
  const plugin = usePluginUpdate()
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
  const settingsLink = useRef<HTMLAnchorElement>(null)
  const attention = !!data?.chosen && (data.next === 'fix' || data.next === 'install')
  const settings = attention ? m.provider__settingsAttention() : m.provider__settings()
  const update =
    show && (latest ? m.update__availableVersion({ version: latest }) : m.update__available())
  // With both updates the icons need more room, so the menu stays a little longer.
  const [icons, menu] =
    update && plugin ? ['max-md:hidden', 'md:hidden'] : ['max-sm:hidden', 'sm:hidden']
  const PluginIcon = plugin?.isPending ? LoaderCircle : Puzzle
  const spin = plugin?.isPending ? 'motion-safe:animate-spin' : undefined
  return (
    <>
      <div className={`flex items-center gap-1 ${icons}`}>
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
        {plugin && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                variant="secondary"
                aria-label={plugin.label}
                aria-disabled={plugin.isPending}
                onClick={({ currentTarget }) => {
                  // This button goes away with the update, so a keyboard goes on beside it.
                  const keyboard = currentTarget.matches(':focus-visible')
                  plugin.start(() => keyboard && settingsLink.current?.focus())
                }}
              >
                <PluginIcon aria-hidden className={spin} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{plugin.label}</TooltipContent>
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
                ref={settingsLink}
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
      <div className={menu}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={narrow}
              size="icon-sm"
              variant={here || attention || update || plugin ? 'secondary' : 'ghost'}
              aria-label={update || plugin ? m.nav__moreUpdate() : m.nav__more()}
            >
              {attention ? (
                <CircleAlert aria-hidden />
              ) : update ? (
                <Download aria-hidden />
              ) : plugin ? (
                <PluginIcon aria-hidden className={spin} />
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
            {plugin && (
              <DropdownMenuItem aria-disabled={plugin.isPending} onSelect={() => plugin.start()}>
                <PluginIcon aria-hidden className={spin} />
                {plugin.label}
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
      <Toaster id={notice} position="bottom-center" closeButton />
      <BugReport
        open={reporting}
        onOpenChange={report}
        onClosed={() => (wide.current?.offsetParent ? wide : narrow).current?.focus()}
      />
    </>
  )
}
