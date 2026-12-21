import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Download } from 'lucide-react'
import { useEffect, useState } from 'react'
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
import { desktop } from '@/lib/desktop'

const day = 86_400_000
const releases = 'https://github.com/onthegonow/opportunity-scout/releases'
const deferred = 'job-applier:defer-update'

function readDeferral() {
  try {
    return localStorage.getItem(deferred) ?? ''
  } catch {
    return ''
  }
}

export function AppUpdates() {
  const update = useQuery({
    queryKey: ['app-updates'],
    queryFn: () => desktop.post('/editor/updates', {}),
    networkMode: 'always',
    staleTime: day,
    refetchInterval: day,
    retry: false,
  })
  const [later, setLater] = useState(readDeferral)
  const [hidden, until] = later.split(':')
  const { installed, latest, available } = update.data ?? {}
  useEffect(() => {
    if (!until) return
    const delay = Math.min(day, Math.max(0, Number(until) - Date.now()))
    const timer = setTimeout(() => setLater(''), delay)
    return () => clearTimeout(timer)
  }, [until])
  const show = available && latest !== hidden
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
        <Button size="sm" variant={show ? 'secondary' : 'ghost'} title={m.update__title()}>
          {show && <Download aria-hidden />}
          {show
            ? m.update__available()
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
          <p role="status">
            {update.isFetching
              ? m.update__checking()
              : update.isError || !latest
                ? m.update__offline()
                : available
                  ? m.update__new({ version: latest })
                  : m.update__current()}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <a
                href={available && latest ? `${releases}/tag/v${latest}` : releases}
                target="_blank"
                rel="noreferrer"
              >
                {m.update__open()}
                <ArrowUpRight aria-hidden />
              </a>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={update.isFetching}
              onClick={() => void update.refetch()}
            >
              {m.update__check()}
            </Button>
            {show && (
              <SheetClose asChild>
                <Button variant="ghost" size="sm" onClick={defer}>
                  {m.update__later()}
                </Button>
              </SheetClose>
            )}
          </div>
          <h3 className="font-semibold">{m.update__manual()}</h3>
          <ol className="list-decimal space-y-3 ps-5 leading-6">
            <li>{m.update__download()}</li>
            <li>{m.update__backup()}</li>
            <li>{m.update__install()}</li>
          </ol>
        </div>
      </SheetContent>
    </Sheet>
  )
}
