import { readPane, writePane } from '@/lib/pane'
import {
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useMutation, useQuery, useQueryClient, useIsMutating } from '@tanstack/react-query'
import { Highlighter, X } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { desktop } from '@/lib/desktop'
import { asI18n, m } from '@/i18n/messages'
import { locate, paint, readSelection } from '@/lib/passages'
import { AttributionContext } from '@/lib/attribution'
import type { Finding } from './Requirements'

export type DocumentKind = 'us' | 'eu' | 'us-main' | 'eu-main' | 'eu-enterprise' | 'letter'
const read = (jobId: string, document: DocumentKind) =>
  desktop.post('/editor/assessment/read', { jobId, document })
type Assessment = Awaited<ReturnType<typeof read>>
/** Assessments as they were at submission. With them, nothing can be marked or changed. */
export type SavedAssessments = Partial<Record<DocumentKind, Assessment>>
type Citation = Awaited<ReturnType<typeof read>>['citations'][number]
type Target = { kind: DocumentKind; number: number; criterion: Citation['criterion'] }
type Preview = Target & { refs: Finding['refs'] }
type Change = {
  document: DocumentKind
  action: 'add' | 'remove'
  citation: Citation
  text?: string
}
const key = (id: string, kind: DocumentKind) => ['assessment', id, kind]
export const matches = (a: Citation['criterion'], b: Citation['criterion']) =>
  a.text === b.text && a.quote === b.quote && a.group === b.group
export function useReview(jobId: string, kind: DocumentKind, watch = true) {
  return useQuery({
    queryKey: key(jobId, kind),
    enabled: !!jobId,
    retry: false,
    queryFn: () => read(jobId, kind),
    refetchInterval: (state) => (watch && state.state.data?.review?.pending ? 4000 : false),
  })
}
export type Controller = {
  jobId: string
  paneKey: string
  step: 'resume' | 'letter'
  restore: string | null
  active?: Target
  preview?: Preview
  select: (target?: Target | Preview) => void
  change: (update: Change) => void
  saving: boolean
  saved?: SavedAssessments
}
export function useAttribution() {
  const value = useContext(AttributionContext)
  if (!value) throw new Error('Missing citation provider')
  return value
}
export function AttributionProvider({
  jobId,
  children,
  step,
  saved,
}: {
  saved?: SavedAssessments
  jobId: string
  children: ReactNode
  step: 'resume' | 'letter'
}) {
  const paneKey = 'pane:' + (jobId || 'main') + ':' + step
  const [target, setTarget] = useState<Target | Preview>()
  const [restore, setRestore] = useState(() =>
    step === 'resume' ? readPane(paneKey + ':evidence') : null,
  )
  const select = useCallback(
    (next?: Target | Preview) => {
      setTarget(next)
      setRestore(null)
      writePane(
        paneKey + ':evidence',
        next && 'refs' in next ? evidenceKey(next.kind, next.criterion) : '',
      )
    },
    [paneKey],
  )
  const preview = target && 'refs' in target ? target : undefined
  const active = preview ? undefined : target
  const client = useQueryClient()
  const mutationKey = ['citations', jobId]
  const saving = useIsMutating({ mutationKey }) > 0
  const [failed, setFailed] = useState<Change>()
  const update = useMutation({
    mutationKey,
    scope: { id: 'citations-' + jobId },
    retry: 2,
    mutationFn: async (change: Change) => {
      await client.cancelQueries({ queryKey: key(jobId, change.document) })
      return desktop.post('/editor/assessment/citation', { jobId, ...change })
    },
    onSuccess: (result, change) => client.setQueryData(key(jobId, change.document), result),
    onError: (_, change) => setFailed(change),
  })
  useEffect(() => {
    if (!target) return
    const stop = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        select(undefined)
      }
    }
    const docs = new Set<Document>([document])
    function bind() {
      for (const frame of document.querySelectorAll<HTMLIFrameElement>('main iframe')) {
        if (frame.contentDocument) docs.add(frame.contentDocument)
      }
      for (const doc of docs) doc.addEventListener('keydown', stop, true)
    }
    bind()
    document.addEventListener('load', bind, true)
    return () => {
      document.removeEventListener('load', bind, true)
      for (const doc of docs) doc.removeEventListener('keydown', stop, true)
    }
  }, [target, select])
  return (
    <AttributionContext.Provider
      value={{
        ...{ jobId, paneKey, step, restore, active, preview, select, saving, saved },
        change: update.mutate,
      }}
    >
      {failed && (
        <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
          {m.cite__error()}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              update.mutate(failed)
              setFailed(undefined)
            }}
          >
            {m.cite__retry()}
          </Button>
        </div>
      )}
      {children}
    </AttributionContext.Provider>
  )
}

// Match the same criterion after reordering without persisting its text or citations.
export function evidenceKey(kind: DocumentKind, row: Citation['criterion']) {
  let hash = 0
  for (const ch of JSON.stringify([row.text, row.quote, row.group])) {
    hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) | 0
  }
  return kind + ':' + hash
}

export function evidenceFor(row: Finding, saved: Citation[], text: string) {
  return saved
    .filter((c) => matches(c.criterion, row))
    .map((c) => ({ ...c, offset: locate(c.quote, c.start, text) }))
}
export type Evidence = ReturnType<typeof evidenceFor>
export function HighlightButton({
  kind,
  row,
  onBegin,
}: {
  kind: DocumentKind
  row: Finding
  onBegin?: () => void
}) {
  const { active, select, saved } = useAttribution()
  if (saved) return null
  const selected = active?.kind === kind && matches(active.criterion, row)
  const label = selected ? m.cite__stop() : m.cite__start({ number: row.number })
  return (
    <Button
      type="button"
      size="icon-sm"
      variant={selected ? 'default' : 'outline'}
      title={label}
      aria-label={label}
      aria-pressed={selected}
      onClick={() => {
        if (selected) {
          select()
          return
        }
        onBegin?.()
        const { number, text, quote, group } = row
        select({ kind, number, criterion: { text, quote, group } })
      }}
    >
      <Highlighter />
    </Button>
  )
}
export function CitationList({
  kind,
  row,
  entries,
}: {
  kind: DocumentKind
  row: Finding
  entries: Evidence
}) {
  const { change, saved } = useAttribution()
  const other = row.refs.filter((r) => !entries.some((e) => e.quote === r.quote))
  return (
    <div className="space-y-1 break-words text-xs">
      {!entries.length && <p className="text-muted-foreground">{m.cite__empty()}</p>}
      {!!entries.length && <p className="font-medium">{m.cite__yours()}</p>}
      {entries.map(({ offset, ...citation }, i) => {
        const label = m.cite__clear({ index: i + 1, number: row.number })
        return (
          <div
            className="flex items-start gap-1 rounded-md bg-muted p-1"
            key={citation.start + ':' + citation.quote}
          >
            <div className="min-w-0 flex-1 whitespace-pre-line p-1">
              {asI18n(citation.quote)}
              {offset < 0 && <p className="text-destructive">{m.cite__noMatch()}</p>}
            </div>
            {!saved && (
              <Button
                variant="ghost"
                size="icon-sm"
                title={label}
                aria-label={label}
                onClick={() => change({ document: kind, action: 'remove', citation })}
              >
                <X />
              </Button>
            )}
          </div>
        )
      })}
      {!!other.length && <p className="font-medium text-muted-foreground">{m.cite__matched()}</p>}
      {other.map((r, i) => (
        <p key={i} className="text-muted-foreground">
          {asI18n(r.quote)}
        </p>
      ))}
    </div>
  )
}

// A real cursor keeps the felt tip at the selection point, including inside the scaled résumé.
const cursor = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="M4 20l5 4-7 2zM5 18l3-6L19 1l8 8-11 11-6 3z" fill="gold" stroke="black" stroke-width="1.5"/><path d="M9 11l8 8" stroke="black" stroke-width="2"/></svg>',
)

export function CitationSurface({
  kind,
  text,
  children,
}: {
  kind: DocumentKind
  text: string
  children: ReactNode
}) {
  const { jobId, active, preview, select, change, saved: kept } = useAttribution()
  const viewed = preview?.kind === kind ? preview : undefined
  const target = active?.kind === kind ? active : undefined
  const live = useReview(kept ? '' : jobId, kind, false)
  const data = kept ? kept[kind] : live.data
  const surface = useRef<HTMLDivElement>(null)
  const [invalid, warn] = useState<Target>()
  const [loaded, reload] = useState(0)
  useLayoutEffect(() => {
    const frame = surface.current?.querySelector('iframe')
    if (!frame) return
    const handler = () => reload((n) => n + 1)
    frame.addEventListener('load', handler)
    return () => frame.removeEventListener('load', handler)
  }, [kind])
  useLayoutEffect(() => {
    const frame = surface.current?.querySelector('iframe')
    const root =
      frame?.contentDocument?.querySelector<HTMLElement>('.page') ??
      surface.current?.querySelector<HTMLElement>('[data-letter-body]')
    if (!root || !text) return
    const doc = root.ownerDocument
    const focused = target ?? viewed
    const saved = (data?.citations ?? []).filter(
      (c) => focused && matches(c.criterion, focused.criterion),
    )
    const passages = viewed && !saved.length ? viewed.refs : saved
    const clear = paint(root, text, passages, !!viewed)
    if (!target) return clear
    const style = doc.createElement('style')
    doc.head.append(style)
    style.textContent =
      '[data-attributing],[data-attributing] *{cursor:url("data:image/svg+xml,' +
      cursor +
      '") 2 25, crosshair!important;user-select:text!important;-webkit-user-select:text!important;outline:none!important}'
    root.dataset.attributing = 'true'
    // A selection may cross editable fields. Keep their contents and undo history intact.
    const editable = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable]')).map(
      (node) => ({ node, value: node.contentEditable }),
    )
    for (const { node } of editable) node.contentEditable = 'false'
    const capture = () => {
      const selected = readSelection(root, text)
      if (selected === undefined) return
      if (!selected) {
        warn(target)
        return
      }
      warn(undefined)
      doc.getSelection()?.removeAllRanges()
      change({
        document: kind,
        action: 'add',
        text,
        citation: { criterion: target.criterion, ...selected },
      })
    }
    function keyboard(e: KeyboardEvent) {
      if (e.key === 'Shift') capture()
    }
    doc.addEventListener('mouseup', capture)
    root.addEventListener('touchend', capture)
    root.addEventListener('keyup', keyboard)
    return () => {
      doc.removeEventListener('mouseup', capture)
      root.removeEventListener('touchend', capture)
      root.removeEventListener('keyup', keyboard)
      for (const { node, value } of editable) node.contentEditable = value
      delete root.dataset.attributing
      clear?.()
      style.remove()
    }
  }, [kind, target, viewed, text, change, data?.citations, loaded])
  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      {target && (
        <Card role="status" variant="notice">
          <Highlighter className="size-4 shrink-0" />
          <span className="flex-1">
            {invalid === target ? m.cite__invalid() : m.cite__tip({ number: target.number })}
          </span>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={m.cite__stop()}
            onClick={() => {
              warn(undefined)
              select()
            }}
          >
            <X />
          </Button>
        </Card>
      )}
      <div ref={surface} className="relative min-h-0 flex-1 overflow-hidden">
        {children}
      </div>
    </div>
  )
}
