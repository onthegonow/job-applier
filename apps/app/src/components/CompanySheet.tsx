import { usePaneChoice } from '@/lib/pane'
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, ExternalLink, GripHorizontal, LoaderCircle, Search } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@project/blocks/ui/sheet'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { prospectsKey } from '@/lib/health'
import { whatFailed } from '@/lib/preview'
import { trackerKey, useTracker, type Job } from '@/lib/tracker'

type Selection = { companyId: string; name: string }
const CompanyContext = createContext<(selection: Selection) => void>(() => {})

export function CompanyLink({ jobId, name }: { jobId: string; name?: string }) {
  const { data } = useTracker()
  const job = data?.jobs.find((row) => row.id === jobId)
  const open = useContext(CompanyContext)
  const label = name ?? job?.company ?? ''
  if (!job) return asI18n(label)
  return (
    <Button type="button" asChild variant="link" size="inline">
      <a
        href={'#company-' + job.companyId}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.preventDefault()
          open({ companyId: job.companyId, name: job.company })
        }}
      >
        {asI18n(label)}
      </a>
    </Button>
  )
}

/** A company's name, with a button beside it that fetches its info until that is there. */
export function CompanyFetch({
  of,
  name,
  info,
  children,
}: {
  of: Parameters<typeof desktop.post<'/editor/company/look-up'>>[1]
  name: string
  info: Job['companyInfo']
  children: ReactNode
}) {
  const client = useQueryClient()
  const place = useRef<HTMLDivElement>(null)
  const focused = useRef(false)
  const fetch = useMutation({
    mutationFn: () => desktop.post('/editor/company/look-up', of),
    // The button stays busy until the lists say how it stands.
    onSettled: () =>
      Promise.all(
        [trackerKey, prospectsKey, ['company-profile']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  })
  const done = info === 'done'
  useLayoutEffect(() => {
    // The button is gone, so whoever was on it goes on from the name.
    if (done && focused.current)
      place.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true })
  }, [done])
  const busy = fetch.isPending || info === 'pending'
  const failed = !busy && (fetch.isError || info === 'failed')
  const label = busy
    ? m.co__fetching({ name })
    : failed
      ? m.co__fetchAgain({ name })
      : m.co__fetch({ name })
  const problem = failed && whatFailed(fetch.error, m.co__fetchFailed())
  return (
    <div ref={place}>
      <div className="flex min-w-0 items-center gap-1">
        <div className="min-w-0">{children}</div>
        {!done && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-my-1.5 shrink-0"
                  aria-label={label}
                  aria-disabled={busy}
                  onFocus={() => (focused.current = true)}
                  onBlur={() => (focused.current = false)}
                  onClick={() => !busy && fetch.mutate()}
                >
                  {busy ? (
                    <LoaderCircle className="motion-safe:animate-spin" />
                  ) : (
                    <Search className={failed ? 'text-destructive' : 'text-muted-foreground'} />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-64">
                {problem && <p>{problem}</p>}
                {label}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </div>
      {/* Only for a press here. Under each row that once failed it would be noise. */}
      <p role="status" className={problem ? 'text-xs text-destructive' : 'sr-only'}>
        {!done && !fetch.isIdle && (problem || (busy && label))}
      </p>
    </div>
  )
}

export function CompanyProvider({ children }: { children: ReactNode }) {
  const [active, show] = useState<Selection>()
  const opener = useRef<Element | null>(null)
  return (
    <CompanyContext.Provider
      value={(selection) => {
        opener.current = document.activeElement
        show(selection)
      }}
    >
      {children}
      <Sheet
        open={!!active}
        onOpenChange={(value) => {
          if (!value) show(undefined)
        }}
      >
        {active && (
          <Profile
            key={active.companyId}
            selection={active}
            restore={() => {
              if (opener.current instanceof HTMLElement)
                opener.current.focus({ preventScroll: true })
            }}
          />
        )}
      </Sheet>
    </CompanyContext.Provider>
  )
}

function Source({ url, label }: { url?: string; label?: string }) {
  if (!url) return null
  let host: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    host = parsed.hostname.replace(/^www\./, '')
  } catch {
    return null
  }
  const text = label ?? host
  return (
    <Button asChild size="inline" variant="link">
      <a href={url} target="_blank" rel="noreferrer">
        {asI18n(text)}
        <ExternalLink className="size-3" />
      </a>
    </Button>
  )
}

const useCompany = (companyId: string) =>
  useQuery({
    queryKey: ['company-profile', companyId],
    queryFn: () => desktop.post('/editor/company', { companyId }),
    refetchInterval: (state) =>
      state.state.data?.pending ||
      (!state.state.data && !state.state.error && state.state.dataUpdateCount < 4)
        ? 2500
        : false,
  })

/** What is known of a company, with its sources. */
export function CompanyFacts({ companyId }: { companyId: string }) {
  const query = useCompany(companyId)
  const company = query.data
  const fields = [
    { label: m.co__summary(), value: company?.summary },
    { label: m.co__industry(), value: company?.industry },
    { label: m.co__product(), value: company?.product },
    { label: m.co__financing(), value: company?.financing, source: company?.financingUrl },
    { label: m.co__employees(), value: company?.employees, source: company?.employeesUrl },
  ]
  if (query.isError)
    return (
      <Button variant="outline" onClick={() => void query.refetch()}>
        {m.job__retry()}
      </Button>
    )
  if (query.isPending) return <p role="status">{m.job__loading()}</p>
  return (
    <>
      <dl className="divide-y border-y">
        {fields.map(({ label, value, source }) => (
          <div key={label} className="space-y-1.5 py-4">
            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">{label}</dt>
            <dd className="space-y-1 text-sm leading-6">
              <p>{value ? asI18n(value) : m.co__unknown()}</p>
              {value && source && <Source url={source} label={m.co__source()} />}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-xs leading-5 text-muted-foreground" role="status">
        {company?.pending
          ? m.co__pending()
          : company?.researchedAt
            ? m.co__checked({ date: new Date(company.researchedAt).toLocaleDateString() })
            : company?.website
              ? m.co__after()
              : m.co__missing()}
      </p>
    </>
  )
}

function Profile({ selection, restore }: { selection: Selection; restore: () => void }) {
  const [side, snap] = usePaneChoice('company-side', 'right', ['left', 'right'] as const)
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ start: number; left: number; id: number } | undefined>(undefined)
  const { companyId, name } = selection
  const company = useCompany(companyId).data
  const title = company?.name ?? name
  function reset() {
    panel.current?.style.removeProperty('translate')
    drag.current = undefined
  }
  return (
    <SheetContent
      ref={panel}
      side={side}
      closeLabel={m.co__close()}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        restore()
      }}
    >
      <SheetHeader>
        <Button
          type="button"
          variant="ghost"
          size="cell"
          onPointerDown={(event) => {
            if (!panel.current || !event.isPrimary || event.button !== 0) return
            drag.current = {
              start: event.clientX,
              left: panel.current.getBoundingClientRect().left,
              id: event.pointerId,
            }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const current = drag.current
            const pane = panel.current
            if (!current || !pane || current.id !== event.pointerId) return
            const offset = Math.min(
              innerWidth - pane.offsetWidth,
              Math.max(0, current.left + event.clientX - current.start),
            )
            pane.style.translate = String(offset - current.left) + 'px 0'
          }}
          onPointerUp={(event) => {
            if (drag.current?.id !== event.pointerId) return
            const moved = Math.abs(event.clientX - drag.current.start) > 5
            reset()
            if (moved) snap(event.clientX < innerWidth / 2 ? 'left' : 'right')
          }}
          onLostPointerCapture={reset}
          onPointerCancel={reset}
          aria-label={m.co__move()}
          title={m.co__move()}
          className="me-7 cursor-grab touch-none select-none active:cursor-grabbing"
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              snap(event.key === 'ArrowLeft' ? 'left' : 'right')
            }
          }}
          onClick={(event) => {
            if (event.detail === 0) snap(side === 'left' ? 'right' : 'left')
          }}
        >
          <GripHorizontal />
          <SheetDescription asChild>
            <span>{m.co__move()}</span>
          </SheetDescription>
        </Button>
        <div className="mt-3 flex items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-muted text-primary">
            <Building2 className="size-6" />
          </span>
          <div className="min-w-0">
            <SheetTitle>{asI18n(title)}</SheetTitle>
            <Source url={company?.website} />
          </div>
        </div>
      </SheetHeader>
      <div className="min-h-0 overflow-y-auto px-5 pb-6">
        <CompanyFacts companyId={companyId} />
      </div>
    </SheetContent>
  )
}
