import { Link, useRouterState } from '@tanstack/react-router'
import { ArrowRight, Bug, CircleAlert, LoaderCircle, Menu, Settings } from 'lucide-react'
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

// From which width the tools stand side by side, by the number of updates. Below it they are one
// small menu, so an update is never cut down to its arrow and the job picker stays readable.
const room = [
  ['max-sm:hidden', 'sm:hidden'],
  ['max-lg:hidden', 'lg:hidden'],
  ['max-xl:hidden', 'xl:hidden'],
  ['max-[90rem]:hidden', 'min-[90rem]:hidden'],
]

/**
 * The end of the header: an update of the app or of the plugin, each in words, then Report a bug
 * and Settings as icons. `job` says that the job picker needs room too. Settings says so when the
 * assistant in use needs the person.
 */
export function HeaderTools({ job }: { job: boolean }) {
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
  const updates = Number(!!update) + Number(!!plugin)
  const [icons, menu] = room[updates && job ? updates + 1 : updates]!
  // The arrow of an update. While one goes on the spinner has its place, at the same width.
  const mark = plugin?.isPending ? (
    <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
  ) : (
    <ArrowRight aria-hidden className="rtl:rotate-180" />
  )
  return (
    <>
      <div className={`flex items-center gap-1 ${icons}`}>
        {update && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild size="pill" variant="outline">
                <Link to="/app/settings" search={{ focus: 'updates' }}>
                  {m.update__available()}
                  <ArrowRight aria-hidden className="rtl:rotate-180" />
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
                size="pill"
                variant="outline"
                aria-busy={plugin.isPending}
                aria-disabled={plugin.isPending}
                onClick={({ currentTarget }) => {
                  // This button goes away with the update, so a keyboard goes on beside it.
                  const keyboard = currentTarget.matches(':focus-visible')
                  plugin.start(() => keyboard && settingsLink.current?.focus())
                }}
              >
                {m.provider__toolsUpdateShort()}
                {mark}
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
              className="relative"
              variant={here || attention || update || plugin ? 'secondary' : 'ghost'}
              aria-label={update || plugin ? m.nav__moreUpdate() : m.nav__more()}
            >
              {plugin?.isPending ? (
                mark
              ) : attention ? (
                <CircleAlert aria-hidden />
              ) : (
                <Menu aria-hidden />
              )}
              {updates > 0 && (
                <span
                  aria-hidden
                  className="absolute end-1 top-1 size-2 rounded-full bg-attention ring-2 ring-background"
                />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {update && (
              <DropdownMenuItem asChild>
                <Link to="/app/settings" search={{ focus: 'updates' }}>
                  {update}
                  <ArrowRight aria-hidden className="ms-auto rtl:rotate-180" />
                </Link>
              </DropdownMenuItem>
            )}
            {plugin && (
              <DropdownMenuItem aria-disabled={plugin.isPending} onSelect={() => plugin.start()}>
                {plugin.label}
                <span className="ms-auto">{mark}</span>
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
