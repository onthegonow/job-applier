import { useViewChoice } from '@/lib/views'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import type { I18nString } from '@pikku/react'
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
import { forClient, WhoHires } from '@/components/WhoHires'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { prospectsKey } from '@/lib/health'
import { whatFailed } from '@/lib/preview'
import { trackerKey, useTracker, type Job } from '@/lib/tracker'

/** `beside` is where it opens on a page whose text should stay in sight, until it is moved there. */
type Selection = {
  companyId: string
  name: string
  beside?: 'left'
  within?: Within
  /** The job it was opened from, which says who that job is with. */
  jobId?: string
}
export type Contact = Awaited<ReturnType<typeof desktop.post<'/editor/outreach'>>>['leads'][number]
/** How the company of a contact belongs to the employer of the job, with what says so. */
type Within = Pick<Contact, 'relation' | 'source'> & { employer: string }
const CompanyContext = createContext<(selection: Selection, opener: HTMLElement) => void>(() => {})

/**
 * The employer of a job, by the job or by its name, as a link that opens what is known of it. Where
 * the company only posted the job, it says so and for whom, unless it is given with a name or `bare`.
 */
export function CompanyLink({
  jobId,
  name,
  of,
  beside,
  bare = !!name,
  size = 'inline',
}: {
  jobId?: string
  name?: string
  /** A company that is no employer here, such as the one a contact leads. */
  of?: Omit<Selection, 'beside'>
  beside?: Selection['beside']
  bare?: boolean
  /** One of `words` for a name inside a line of text of that size. */
  size?: 'inline' | 'words' | `words-${'xs' | 'base' | 'xl'}`
}) {
  const { data } = useTracker()
  const job = data?.jobs.find((row) => (jobId ? row.id === jobId : row.company === name))
  const open = useContext(CompanyContext)
  const company =
    of ?? (job && { companyId: job.companyId, name: job.company, jobId: jobId && job.id })
  const label = name ?? company?.name ?? ''
  if (!company) return asI18n(label)
  const link = (
    <Button type="button" asChild variant="link" size={size}>
      <a
        href={'#company-' + company.companyId}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.preventDefault()
          open({ ...company, beside }, event.currentTarget)
        }}
      >
        {asI18n(label)}
      </a>
    </Button>
  )
  if (bare || !jobId || !job?.postedFor) return link
  const [before, after = ''] = m.co__via({ company: '\n' }).split('\n')
  return (
    <span>
      {asI18n(before)}
      {link}
      {asI18n(after)}
      <ForClient job={job} beside={beside} size={size} />
    </span>
  )
}

/** Who a job is with that its company only posted. A client with a name opens what is known of it. */
function ForClient({
  job: { id, postedFor },
  ...link
}: { job: Job } & Pick<ComponentProps<typeof CompanyLink>, 'beside' | 'size'>) {
  if (!postedFor) return null
  const { client, clientId: companyId } = postedFor
  if (!client || !companyId) return <> · {forClient(postedFor)}</>
  const [before, after = ''] = m.co__forClient({ client: '\n' }).split('\n')
  const lead = <> · {asI18n(before)}</>
  return (
    <>
      {lead}
      <CompanyLink of={{ companyId, name: client, jobId: id }} {...link} />
      {asI18n(after)}
    </>
  )
}

/** A sentence of the app that names an employer, with that name as its link. */
export function CompanyIn({
  text,
  ...employer
}: {
  text: (name: string) => I18nString
} & ComponentProps<typeof CompanyLink>) {
  const { data } = useTracker()
  const { jobId, size = 'words', beside } = employer
  const job = jobId ? data?.jobs.find(({ id }) => id === jobId) : undefined
  const [before, after = ''] = text('\n').split('\n')
  return (
    <>
      {asI18n(before)}
      <CompanyLink {...employer} size={size} bare />
      {asI18n(after)}
      {job && <ForClient job={job} size={size} beside={beside} />}
    </>
  )
}

type Asked = Parameters<typeof desktop.post<'/editor/company/look-up'>>[1]
function useLookUp() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (of: Asked) => desktop.post('/editor/company/look-up', of),
    // The button stays busy until the lists say how it stands.
    onSettled: () =>
      Promise.all(
        [trackerKey, prospectsKey, ['company-profile']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  })
}

/** A company's name, with a button beside it that fetches its info until that is there. */
export function CompanyFetch({
  of,
  name,
  info,
  children,
}: {
  of: Asked
  name: string
  info: Job['companyInfo']
  children: ReactNode
}) {
  const place = useRef<HTMLDivElement>(null)
  const focused = useRef(false)
  const fetch = useLookUp()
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
                  onClick={() => !busy && fetch.mutate(of)}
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
  const opener = useRef<HTMLElement | null>(null)
  return (
    <CompanyContext.Provider
      value={(selection, from) => {
        // Not the focused element: a click gives a link no focus in the Mac window.
        opener.current = from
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
            restore={() => opener.current?.focus({ preventScroll: true })}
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

/** Whether the company belongs to the employer of the job, and where that is said. */
function Belongs({ employer, relation, source }: Within) {
  if (relation !== 'part' || !source)
    return <p className="text-sm text-muted-foreground">{m.co__relationUnknown({ employer })}</p>
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{m.co__partOf({ employer })}</p>
      <p className="text-xs leading-5 text-muted-foreground">
        {m[`co__said_${source.from}`]({ employer, quote: source.quote })}
      </p>
    </div>
  )
}

/** What is known of a company, with its sources. `start` looks it up when nobody has yet. */
export function CompanyFacts({ companyId, start }: { companyId: string; start?: boolean }) {
  const query = useCompany(companyId)
  const look = useLookUp()
  const company = query.data
  const { mutate, isIdle } = look
  const first = start && isIdle && company?.lookup === 'none' && !company.pending
  useEffect(() => {
    if (first) mutate({ companyId })
  }, [first, mutate, companyId])
  if (query.isError)
    return (
      <Button variant="outline" onClick={() => void query.refetch()}>
        {m.job__retry()}
      </Button>
    )
  if (query.isPending) return <p role="status">{m.job__loading()}</p>
  const { summary, product } = company ?? {}
  const fields = [
    { label: m.co__summary(), value: summary ?? product },
    { label: m.co__industry(), value: company?.industry },
    // Without an overview the product stands in its place.
    ...(summary ? [{ label: m.co__product(), value: product }] : []),
    { label: m.co__financing(), value: company?.financing, source: company?.financingUrl },
    { label: m.co__employees(), value: company?.employees, source: company?.employeesUrl },
  ]
  const busy = look.isPending || first || company?.pending
  const failed = !busy && (look.isError || company?.lookup === 'failed')
  return (
    <>
      {(company?.researchedAt || fields.some(({ value }) => value)) && (
        <dl className="mb-4 divide-y border-y">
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
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs leading-5 text-muted-foreground">
        <p role="status" className="flex min-w-0 items-center gap-2">
          {busy && <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />}
          {busy
            ? m.co__pending()
            : failed
              ? whatFailed(look.error, company?.website ? m.co__fetchFailed() : m.co__missing())
              : company?.researchedAt
                ? m.co__checked({ date: new Date(company.researchedAt).toLocaleDateString() })
                : m.co__after()}
        </p>
        {company && (failed || company.researchedAt) && (
          <Button
            size="sm"
            variant="outline"
            aria-disabled={busy}
            onClick={() => !busy && mutate({ companyId, again: true })}
          >
            {m.co__again()}
          </Button>
        )}
      </div>
    </>
  )
}

function Profile({ selection, restore }: { selection: Selection; restore: () => void }) {
  const [side, snap] = useViewChoice(
    selection.beside ? 'company:side-beside' : 'company:side',
    selection.beside ?? 'right',
    ['left', 'right'] as const,
  )
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ start: number; left: number; id: number } | undefined>(undefined)
  const { companyId, name } = selection
  const company = useCompany(companyId).data
  const title = company?.name ?? name
  const { data } = useTracker()
  const job = data?.jobs.find(({ id }) => id === selection.jobId)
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
      <div className="min-h-0 space-y-4 overflow-y-auto px-5 pb-6">
        {selection.within && <Belongs {...selection.within} />}
        {data && job && <WhoHires job={job} view={data} />}
        <CompanyFacts companyId={companyId} start />
      </div>
    </SheetContent>
  )
}
