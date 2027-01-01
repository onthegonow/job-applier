import { usePaneScroll } from '@/lib/pane'
import { useViewOpen } from '@/lib/views'
import { CitationSurface, type DocumentKind, useAttribution } from './Attribution'
import { Hint } from '../Hint'
import { ListingButton } from '../ListingLink'
import {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { postingMissing } from '@/lib/preview'
import { markPosting } from '@/lib/passages'
import { createPortal } from 'react-dom'
import { CompanyLink } from '../CompanySheet'
import { isSubmitted, useJob } from '@/lib/tracker'
import type { ReactNode } from 'react'
import { ArrowLeftRight, FileText } from 'lucide-react'
import { cn } from '@project/blocks/lib/utils'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { asI18n, m } from '@/i18n/messages'
import { RequirementResponses } from './RequirementResponses'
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
  single = false,
  children,
}: {
  actions?: ReactNode
  showingPosting: boolean
  togglePosting?: () => void
  busy: boolean
  mode: ComparisonMode
  onMode: (mode: ComparisonMode) => void
  onSwap: () => void
  /** Gets the controls for the job posting, to place them among its own. */
  coverage?: (posting: ReactNode) => ReactNode
  /** There is nothing to compare with, so the layout controls are left out. */
  single?: boolean
  children: ReactNode
}) {
  const { job } = useJob()
  const { select, step } = useAttribution()
  const [responses, showResponses] = useViewOpen(`${step}:lines-open`, false)
  const responsesId = useId()
  const responsesButton = useRef<HTMLButtonElement>(null)
  const workspace = useRef<HTMLDivElement>(null)
  const showWorkspace = useCallback(() => {
    workspace.current?.scrollIntoView({ block: 'start' })
    if (!workspace.current?.contains(document.activeElement))
      responsesButton.current?.focus({ preventScroll: true })
  }, [])
  // One element for the tools of the whole page, which the toolbar of a document takes in. They
  // stay the same controls when that is another document.
  const [tools] = useState(() => {
    const host = document.createElement('div')
    host.className = 'contents'
    return host
  })
  const used = useRef<HTMLElement>(undefined)
  // A control that moved with its toolbar loses the focus. While the change is saved it is disabled
  // and cannot take it back yet.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) used.current?.focus({ preventScroll: true })
    if (document.activeElement !== document.body && !used.current?.matches(':disabled'))
      used.current = undefined
  })
  const postingLabel = showingPosting ? m.job__hideDescription() : m.job__showDescription()
  const posting = job && togglePosting && (
    <>
      <Hint text={postingLabel}>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={showingPosting}
          disabled={busy}
          onClick={togglePosting}
        >
          <FileText />
          <span>{postingLabel}</span>
        </Button>
      </Hint>
      <ListingButton job={job} />
    </>
  )
  const panes = Children.toArray(children)
  const beside = panes.findIndex((pane) => isValidElement(pane) && pane.type === PostingPane)
  const withTools = beside < 0 ? panes.length - 1 : beside
  return (
    <div className="mx-auto flex max-w-screen-2xl flex-col gap-2 px-3 pt-2 md:h-full md:px-6">
      {job && responses && (
        <RequirementResponses
          key={job.id + step}
          id={responsesId}
          jobId={job.id}
          document={step}
          submitted={isSubmitted(job)}
          onUsed={showWorkspace}
          onClose={() => {
            showResponses(false)
            responsesButton.current?.focus()
          }}
        />
      )}
      <div
        ref={workspace}
        data-comparison
        className={cn(
          'flex min-h-0 flex-col gap-2',
          // The table and the documents each get the height of the page, which scrolls between them.
          responses ? 'md:h-full md:shrink-0' : 'md:flex-1',
        )}
      >
        <div className="comparison-coverage flex min-w-0 shrink-0 flex-wrap items-center gap-2">
          {coverage ? coverage(posting) : posting}
        </div>
        {createPortal(
          <>
            {job && (
              <Button
                ref={responsesButton}
                size="sm"
                variant="outline"
                aria-expanded={responses}
                aria-controls={responses ? responsesId : undefined}
                onClick={() => showResponses(!responses)}
              >
                {m.responses__title()}
              </Button>
            )}
            <div className={single ? 'hidden' : 'flex items-center gap-1'}>
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={m.job__swap()}
                title={m.job__swap()}
                onClick={(event) => {
                  used.current = event.currentTarget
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
                  used.current = event.currentTarget
                  select()
                  onMode(event.currentTarget.value as ComparisonMode)
                }}
              >
                {(['both', 'left', 'right'] as const).map((key) => (
                  <NativeSelectOption key={key} value={key}>
                    {m[`job__${key}`]()}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {actions}
          </>,
          tools,
        )}
        <div
          className={
            mode === 'both'
              ? 'comparison-grid grid gap-x-3 gap-y-2 md:grid-cols-2'
              : 'comparison-grid comparison-single mx-auto grid w-full max-w-4xl gap-y-2'
          }
        >
          {panes.map((pane, index) => (
            <PaneTools.Provider
              key={isValidElement(pane) ? pane.key : index}
              value={index === withTools ? tools : undefined}
            >
              {pane}
            </PaneTools.Provider>
          ))}
        </div>
      </div>
    </div>
  )
}

const PaneTools = createContext<HTMLElement | undefined>(undefined)

export function DocumentPane({
  review,
  hideReview,
  toolbar,
  status,
  notices,
  children,
  kind,
  text,
}: {
  hideReview?: boolean
  review?: ReactNode
  kind?: DocumentKind
  text?: string
  toolbar: ReactNode
  /** In a few words, at the end of the row. */
  status?: ReactNode
  /** Below the row. */
  notices?: ReactNode
  children: ReactNode
}) {
  const tools = useContext(PaneTools)
  const takeTools = useCallback(
    (slot: HTMLDivElement | null) => {
      if (slot && tools) slot.append(tools)
    },
    [tools],
  )
  return (
    <section className="row-span-2 grid min-h-0 min-w-0 grid-rows-subgrid">
      <div className="flex min-h-8 flex-wrap content-start items-center gap-1">
        {toolbar}
        <span className="flex-1" />
        {status && (
          <span role="status" className="text-xs text-muted-foreground">
            {status}
          </span>
        )}
        <div ref={takeTools} className="contents" />
        {notices}
      </div>
      <div className="@container relative min-h-0 overflow-hidden rounded-lg border bg-background shadow-sm max-md:h-112">
        <div
          className="absolute inset-0"
          inert={!!review && !hideReview}
          aria-hidden={!!review && !hideReview}
        >
          {kind ? (
            <CitationSurface kind={kind} text={text ?? ''}>
              {children}
            </CitationSurface>
          ) : (
            children
          )}
        </div>
        {review && <div hidden={hideReview}>{review}</div>}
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
  const [sources, setSources] = useState<{ target: Element; label: string }[]>([])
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
            // The archive remains inert. Only React portals expose trusted destinations.
            const sourceLabel = doc?.querySelector('header > small:first-child')
            const original = doc?.querySelector('header > small:last-child a')
            const references = []
            if (doc && job && sourceLabel && original) {
              const slot = doc.createElement('span')
              references.push(
                { target: sourceLabel, label: sourceLabel.textContent ?? job.source },
                { target: slot, label: original.textContent ?? job.source },
              )
              sourceLabel.replaceChildren()
              original.replaceWith(slot)
            }
            doc?.querySelectorAll('a[href]').forEach((a) => a.removeAttribute('href'))
            setSources(references)
            setArticle(doc?.querySelector('article') ?? null)
          }}
        />
      ) : archive.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 p-4 text-sm">
          <p className="basis-full">
            {postingMissing(archive.error) ? m.job__postingMissing() : m.job__archiveError()}
          </p>
          <Button size="sm" variant="outline" onClick={() => void archive.refetch()}>
            {m.job__retry()}
          </Button>
        </div>
      ) : (
        m.job__loading()
      )}
      {job &&
        sources.map(({ target, label }, index) =>
          createPortal(
            <Button asChild variant="link" size="inline">
              <a
                href={job.url}
                rel="noreferrer"
                target="_blank"
                onClick={(e) => {
                  e.preventDefault()
                  window.open(job.url, '_blank', 'noopener,noreferrer')
                }}
              >
                {asI18n(label)}
              </a>
            </Button>,
            target,
            String(index),
          ),
        )}
      {heading && job && createPortal(<CompanyLink jobId={job.id} />, heading)}
    </DocumentPane>
  )
}
