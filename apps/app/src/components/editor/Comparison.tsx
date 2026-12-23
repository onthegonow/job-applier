import { readPane, usePaneChoice, usePaneScroll } from '@/lib/pane'
import { CitationSurface, type DocumentKind, useAttribution } from './Attribution'
import { ListingLink } from '../ListingLink'
import { useLayoutEffect, useState } from 'react'
import { markPosting } from '@/lib/passages'
import { createPortal } from 'react-dom'
import { CompanyLink } from '../CompanySheet'
import { useJob } from '@/lib/tracker'
import type { ReactNode } from 'react'
import { ArrowLeftRight, PanelLeft, PanelTop } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { SheetReview } from './SheetReview'
import type { useRequirements } from './Requirements'
import type { ComparisonMode } from '@/lib/comparison'

export type { ComparisonMode } from '@/lib/comparison'
export function visibleSides(mode: ComparisonMode) {
  return (['left', 'right'] as const).filter((side) => mode === 'both' || mode === side)
}

export function Comparison({
  actions,
  showingPosting,
  togglePosting,
  busy,
  mode,
  onMode,
  onSwap,
  coverage,
  children,
}: {
  actions?: ReactNode
  showingPosting: boolean
  togglePosting?: () => void
  busy: boolean
  mode: ComparisonMode
  onMode: (mode: ComparisonMode) => void
  onSwap: () => void
  coverage?: ReactNode
  children: ReactNode
}) {
  const { job } = useJob()
  const { select, paneKey } = useAttribution()
  const [position, setPosition] = usePaneChoice(
    paneKey + ':position',
    readPane('requirements-position') === 'top' ? 'top' : 'left',
    ['top', 'left'] as const,
  )
  return (
    <div
      data-requirements-position={position}
      className="mx-auto flex max-w-screen-2xl flex-col gap-2 pt-2 md:h-full"
    >
      <div className="comparison-bar relative flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-2 rounded-lg border bg-background px-3 py-2 has-[[data-review-toggle=shared]]:pe-12">
        <div className="comparison-coverage contents">
          {coverage}
          {job && togglePosting && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                aria-expanded={showingPosting}
                disabled={busy}
                onClick={togglePosting}
              >
                {showingPosting ? m.job__hideDescription() : m.job__showDescription()}
              </Button>
              <ListingLink job={job} />
            </div>
          )}
        </div>
        <div className="comparison-tools contents">
          <div
            role="group"
            aria-label={m.job__position()}
            className="requirements-position hidden items-center gap-0.5 rounded-lg bg-muted p-0.5"
          >
            {(['top', 'left'] as const).map((value) => {
              const Icon = value === 'top' ? PanelTop : PanelLeft
              const label = value === 'top' ? m.job__positionTop() : m.job__positionLeft()
              return (
                <Button
                  key={value}
                  size="sm"
                  variant={position === value ? 'outline' : 'ghost'}
                  aria-pressed={position === value}
                  title={label}
                  aria-label={label}
                  className="h-7"
                  onClick={() => setPosition(value)}
                >
                  <Icon />
                  {value === 'top' ? m.job__topLayout() : m.job__leftLayout()}
                </Button>
              )
            })}
          </div>
          {job && <SheetReview paneKey={paneKey} />}
          <div className="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={m.job__swap()}
              title={m.job__swap()}
              onClick={() => {
                if (mode !== 'both') select()
                onSwap()
              }}
              disabled={busy}
            >
              <ArrowLeftRight />
            </Button>
            <NativeSelect
              size="sm"
              aria-label={m.job__both()}
              disabled={busy}
              value={mode}
              onChange={(event) => {
                select()
                onMode(event.currentTarget.value as ComparisonMode)
              }}
            >
              {(['both', 'left', 'right'] as const).map((key) => (
                <option key={key} value={key}>
                  {m[`job__${key}`]()}
                </option>
              ))}
            </NativeSelect>
          </div>
          {actions}
        </div>
      </div>
      <div
        className={
          mode === 'both'
            ? 'comparison-grid grid gap-x-3 gap-y-2 md:grid-cols-2'
            : 'comparison-grid mx-auto grid w-full max-w-4xl gap-y-2'
        }
      >
        {children}
      </div>
    </div>
  )
}

export function DocumentPane({
  toolbar,
  children,
  kind,
  text,
}: {
  kind?: DocumentKind
  text?: string
  toolbar: ReactNode
  children: ReactNode
}) {
  return (
    <section className="row-span-2 grid min-h-0 min-w-0 grid-rows-subgrid">
      <div className="flex min-h-8 flex-wrap items-center gap-1">{toolbar}</div>
      <div className="relative min-h-0 overflow-hidden rounded-lg border bg-background shadow-sm max-md:h-112">
        {kind ? (
          <CitationSurface kind={kind} text={text ?? ''}>
            {children}
          </CitationSurface>
        ) : (
          children
        )}
      </div>
    </section>
  )
}

export function PostingPane({
  archive,
  picker,
  selectedQuote,
}: {
  archive: ReturnType<typeof useRequirements>['archive']
  picker?: ReactNode
  selectedQuote?: string
}) {
  const { job } = useJob()
  const { preview, active, paneKey } = useAttribution()
  const scroll = usePaneScroll(paneKey + ':posting')
  const quote = (preview ?? active)?.criterion.quote ?? selectedQuote
  const [article, setArticle] = useState<HTMLElement | null>(null)
  const [missing, markMissing] = useState<string>()
  useLayoutEffect(() => {
    if (!article || !quote) return
    const clear = markPosting(article, quote)
    const frame = requestAnimationFrame(() => markMissing(clear ? undefined : quote))
    return () => {
      cancelAnimationFrame(frame)
      clear?.()
    }
  }, [article, quote])
  const [heading, setHeading] = useState<HTMLElement | null>(null)
  return (
    <DocumentPane
      toolbar={
        <>
          {picker ?? <h2 className="text-sm font-semibold">{m.job__description()}</h2>}
          {quote && quote === missing && (
            <span role="status" className="text-xs text-muted-foreground">
              {m.job__sourceMissing()}
            </span>
          )}
        </>
      }
    >
      {archive.data ? (
        <iframe
          ref={scroll}
          title={m.job__archive()}
          srcDoc={archive.data.html}
          sandbox="allow-same-origin"
          className="absolute inset-0 size-full border-0"
          onLoad={(event) => {
            const doc = event.currentTarget.contentDocument
            const target = doc?.querySelector<HTMLElement>('h1 + h2')
            if (
              job &&
              target &&
              target.textContent?.trim().toLowerCase() === job.company.trim().toLowerCase()
            ) {
              target.replaceChildren()
              setHeading(target)
            }
            // Keep the archive sandboxed. Only the two posting references open the trusted job URL.
            const sourceLabel = doc?.querySelector('header > small:first-child')
            const original = doc?.querySelector('header > small:last-child a')
            if (doc && job && sourceLabel && original) {
              const link = doc.createElement('a')
              link.textContent = sourceLabel.textContent
              link.href = job.url
              sourceLabel.replaceChildren(link)
              original.setAttribute('href', job.url)
            }
            doc?.addEventListener('click', (ev) => {
              const anchor = (ev.target as Element).closest('a')
              if (!anchor) return
              ev.preventDefault()
              if (job && (anchor === original || sourceLabel?.contains(anchor)))
                window.open(job.url, '_blank', 'noopener,noreferrer')
            })
            setArticle(doc?.querySelector('article') ?? null)
          }}
        />
      ) : archive.error ? (
        m.job__archiveError()
      ) : (
        m.job__loading()
      )}
      {heading && job && createPortal(<CompanyLink jobId={job.id} />, heading)}
    </DocumentPane>
  )
}
