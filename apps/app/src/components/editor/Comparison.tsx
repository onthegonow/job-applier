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
  return (
    <DocumentPane
      toolbar={picker ?? <h2 className="text-sm font-semibold">{m.job__description()}</h2>}
    >
      {archive.data ? (
        <iframe
          title={m.job__archive()}
          ref={source}
          srcDoc={archive.data.html}
          sandbox="allow-same-origin"
          className="absolute inset-0 size-full border-0"
          onLoad={(event) => {
            event.currentTarget.contentDocument?.addEventListener('click', (ev) => {
              if ((ev.target as Element).closest('a')) ev.preventDefault()
            })
            onReady?.()
          }}
        />
      ) : archive.error ? (
        m.job__archiveError()
      ) : (
        m.job__loading()
      )}
    </DocumentPane>
  )
}
