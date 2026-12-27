import { useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { useContext, useEffect, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@project/blocks/ui/sheet'
import { m } from '@/i18n/messages'
import { desktop, PendingSaveContext } from '@/lib/desktop'
import { inMacApp, reportUnsaved, useAppUpdate } from '@/lib/updates'
import { UpdatePanel } from './UpdatePanel'

const day = 86_400_000
const deferred = 'job-applier:defer-update'

function readDeferral() {
  try {
    return localStorage.getItem(deferred) ?? ''
  } catch {
    return ''
  }
}

export function AppUpdates() {
  // A browser tab cannot ask the Mac app, so it shows what the app told the server.
  const heard = useQuery({
    queryKey: ['app-updates'],
    queryFn: () => desktop.post('/editor/updates', {}),
    networkMode: 'always',
    refetchInterval: 60_000,
    retry: false,
  })
  const { update, ask } = useAppUpdate()
  const unsaved = useContext(PendingSaveContext)
  useEffect(() => {
    reportUnsaved(unsaved)
    return () => reportUnsaved(false)
  }, [unsaved])
  const [later, setLater] = useState(readDeferral)
  const [hidden, until] = later.split(':')
  const installed = update?.installed ?? heard.data?.installed
  const latest = update ? update.latest : heard.data?.latest
  // In the app the notice waits until the download is ready to install.
  const available = update ? update.ready : heard.data?.available
  useEffect(() => {
    if (!until) return
    const delay = Math.min(day, Math.max(0, Number(until) - Date.now()))
    const timer = setTimeout(() => setLater(''), delay)
    return () => clearTimeout(timer)
  }, [until])
  const show = available && latest !== hidden
  // Without a code the app gets no updates, and nothing else on the page says so.
  const needsCode = !show && !update?.off && !!update?.problem?.startsWith('invite-')
  const defer = () => {
    const value = `${latest}:${Date.now() + day}`
    setLater(value)
    try {
      localStorage.setItem(deferred, value)
    } catch {
      // The in-memory choice still applies if local storage is disabled.
    }
  }

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          size="sm"
          variant={show || needsCode ? 'secondary' : 'ghost'}
          title={m.update__title()}
        >
          {show && <Download aria-hidden />}
          {show
            ? m.update__available()
            : needsCode
              ? m.update__invite_needed()
              : installed
                ? m.update__version({ version: installed })
                : m.update__title()}
        </Button>
      </SheetTrigger>
      <SheetContent closeLabel={m.update__close()} className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{m.update__title()}</SheetTitle>
          <SheetDescription>
            {installed && m.update__installed({ version: installed })}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-4 text-sm">
          {update ? (
            <UpdatePanel update={update} ask={ask} unsaved={unsaved} />
          ) : (
            !inMacApp() && (
              <p role="status">
                {available && latest
                  ? m.update__elsewhere({ version: latest })
                  : m.update__app_only()}
              </p>
            )
          )}
          {show && (
            <SheetClose asChild>
              <Button variant="ghost" size="sm" onClick={defer}>
                {m.update__later()}
              </Button>
            </SheetClose>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
