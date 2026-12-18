import { ListingLink } from '../ListingLink'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { CompanyLink } from '../CompanySheet'
import { useJob } from '@/lib/tracker'
import type { ReactNode, Ref } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { asI18n, m } from '@/i18n/messages'
import { SheetReview } from './SheetReview'
import type { useRequirements } from './Requirements'

export type ComparisonMode = 'both' | 'left' | 'right'
export function visibleSides(mode: ComparisonMode) {
  return (['left', 'right'] as const).filter((side) => mode === 'both' || mode === side)
}

export function Comparison({
  title,
  help,
  actions,
  hasJob,
  busy,
  mode,
  onMode,
  onSwap,
  coverage,
  children,
}: {
  title: string
  help?: ReactNode
  actions?: ReactNode
  hasJob: boolean
  busy: boolean
  mode: ComparisonMode
  onMode: (mode: ComparisonMode) => void
  onSwap: () => void
  coverage?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="mx-auto flex max-w-screen-2xl flex-col gap-2 pt-2 md:h-full">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold">{asI18n(title)}</h1>
        <span className="me-auto text-xs text-muted-foreground">{help}</span>
        {actions}
        <Button size="sm" variant="outline" onClick={onSwap} disabled={busy}>
          <ArrowLeftRight />
          {m.job__swap()}
        </Button>
        <NativeSelect
          size="sm"
          aria-label={m.job__both()}
          disabled={busy}
          value={mode}
          onChange={(event) => onMode(event.currentTarget.value as ComparisonMode)}
        >
          {(['both', 'left', 'right'] as const).map((key) => (
            <option key={key} value={key}>
              {m[`job__${key}`]()}
            </option>
          ))}
        </NativeSelect>
        {hasJob && <SheetReview />}
      </div>
      {coverage}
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

export function DocumentPane({ toolbar, children }: { toolbar: ReactNode; children: ReactNode }) {
  return (
    <section className="row-span-2 grid min-h-0 min-w-0 grid-rows-subgrid">
      <div className="flex min-h-8 flex-wrap items-center gap-1">{toolbar}</div>
      <div className="relative min-h-0 overflow-hidden rounded-lg border bg-background shadow-sm max-md:h-112">
        {children}
      </div>
    </section>
  )
}

export function PostingPane({
  archive,
  picker,
  source,
  onReady,
}: {
  archive: ReturnType<typeof useRequirements>['archive']
  picker?: ReactNode
  source?: Ref<HTMLIFrameElement>
  onReady?: () => void
}) {
  const { job } = useJob()
  const [heading, setHeading] = useState<HTMLElement | null>(null)
  return (
    <DocumentPane
      toolbar={
        <>
          {picker ?? <h2 className="text-sm font-semibold">{m.job__description()}</h2>}
          {job && <ListingLink job={job} />}
        </>
      }
    >
      {archive.data ? (
        <iframe
          title={m.job__archive()}
          ref={source}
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
            onReady?.()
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
