// A résumé or a cover letter while the person works on it. What only one of them has, such as the
// paper of a résumé or the outline of a letter, comes from its page.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FileText, PencilLine } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { asI18n, m } from '@/i18n/messages'
import { targetKey } from '@/lib/line-targets'
import { problem } from '@/lib/preview'
import { useViewOpen } from '@/lib/views'
import { LiveEditor } from '@/plate/LiveEditor'
import { Hint } from '../Hint'
import { useAttribution, type DocumentKind } from './Attribution'
import { DocumentPane } from './Comparison'
import { GenerationControls, useProblem, type Generation } from './Generation'

/**
 * A document as it is saved. The page keeps its own copy while the person types. In between it
 * follows the server, where the assistant or another window can change it.
 */
export function useSavedDocument<T extends { version: string }>(
  queryKey: unknown[],
  read: () => Promise<T>,
  /** What has to open the editor again when it changes, beside the version. */
  mark: (data: T) => string | undefined,
  enabled = true,
) {
  const cache = useQueryClient()
  const { data, error, refetch, isPending } = useQuery({
    ...{ queryKey, queryFn: read, enabled },
    ...{ gcTime: 0, staleTime: Infinity, retry: false },
  })
  const [busy, setBusy] = useState(false)
  const [epoch, reset] = useState(0)
  /** What is saved instead, once it is known that somebody else changed it. */
  const [conflict, setConflict] = useState<T>()
  const keep = (next: T) => cache.setQueryData(queryKey, next)
  return {
    ...{ data, error, refetch, busy, setBusy, epoch, conflict },
    loading: enabled && isPending,
    keep,
    async refresh() {
      const fresh = await read().catch(() => undefined)
      if (!fresh || !data || cache.getQueryData(queryKey) !== data) return fresh
      if (fresh.version !== data.version || mark(fresh) !== mark(data)) {
        keep(fresh)
        reset((v) => v + 1)
      }
      return fresh
    },
    /** Saves, and finds out why it failed: a lost answer can mean that it is saved. */
    async save<R extends T>(send: () => Promise<R>, saved: (fresh: T) => boolean) {
      try {
        const next = await send()
        keep(next)
        return next
      } catch (error) {
        const fresh = await read()
        if (fresh.version === data?.version) throw error
        if (!saved(fresh)) {
          setConflict(fresh)
          throw error
        }
        keep(fresh)
        return fresh
      }
    },
    setConflict,
    /** Keeps what is on this page: the next save goes over the other one. */
    keepMine() {
      if (conflict) keep(conflict)
      setConflict(undefined)
    },
  }
}
export type SavedDocument = Omit<
  ReturnType<typeof useSavedDocument<{ version: string }>>,
  'keep' | 'save' | 'setConflict' | 'conflict' | 'data' | 'refresh'
> & { data?: { version: string }; conflict?: object; refresh: () => Promise<unknown> }

type Editor = ComponentProps<typeof LiveEditor>
type Own = 'kind' | 'reuseKey' | 'onReuse' | 'onBusy' | 'onPrint' | 'print' | 'locked'

export function DocumentEditor({
  kind,
  text,
  saved,
  editor,
  generation,
  blocked = false,
  locked = false,
  mine = false,
  picker,
  tools,
  done,
  notices,
  cover,
  onEditor,
  children,
}: {
  kind: DocumentKind
  /** What it says, for the evidence. */
  text?: string
  saved: SavedDocument
  /** Left out for a document that is only shown. */
  editor?: Omit<Editor, Own>
  /** Left out for a document without a job. */
  generation?: Generation
  /** Whether nothing can be generated now. */
  blocked?: boolean
  /** Whether nothing can be typed now. */
  locked?: boolean
  /** Whether this page's text can be saved over another one. */
  mine?: boolean
  picker?: ReactNode
  tools?: ReactNode
  /** What the last action did, once everything is saved. */
  done?: ReactNode
  notices?: ReactNode
  /** Stands over the editor, which stays as it is behind it. */
  cover?: ReactNode
  /** The person goes to the editor or its PDF. Has to stay the same between renders. */
  onEditor?: () => void
  /** The document as it reads, where the evidence is marked. */
  children: ReactNode
}) {
  const { data, error, busy, conflict, epoch } = saved
  // Kept here because a change on the server mounts the editor again.
  const [asPdf, keepPdf, setPrint] = useViewOpen(
    kind === 'letter' ? 'letter:pdf' : 'resume:pdf',
    false,
  )
  const print = asPdf && !!editor?.pdf
  const { active, preview, select } = useAttribution()
  const citing = active?.kind === kind || preview?.kind === kind
  const failed = useProblem(generation?.state)
  const { result, step, running = false } = generation?.state ?? {}
  const paused = !data || busy || locked || !!conflict
  const { refresh } = saved
  const latest = useRef(refresh)
  useEffect(() => {
    latest.current = refresh
  })
  useEffect(() => {
    if (paused) return
    const timer = setInterval(() => {
      if (!document.hidden) void latest.current()
    }, 4500)
    return () => clearInterval(timer)
  }, [paused])
  const showEditor = useCallback(
    (print = false) => {
      select()
      onEditor?.()
      setPrint(print)
    },
    [select, onEditor],
  )
  const bringUp = useCallback(() => showEditor(), [showEditor])
  const shown = editor && data && !error
  const printing = print && !citing && !cover
  const working = step ? asI18n(step) : m.gen__busy()
  return (
    <DocumentPane
      kind={kind}
      text={text}
      hideReview={citing}
      toolbar={
        <>
          {picker}
          {generation && shown && (
            <GenerationControls
              {...generation}
              open={!!editor.changes.length}
              disabled={blocked || busy || !!conflict}
            />
          )}
          {shown && (
            // Here and not in the editor, which a chosen requirement covers with its evidence.
            <Hint text={printing ? m.lab__back() : m.lab__print()}>
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={m.lab__print()}
                aria-pressed={printing}
                disabled={(locked && !result) || !editor.pdf}
                onClick={() => {
                  showEditor(!printing)
                  keepPdf(!printing)
                }}
              >
                {printing ? <PencilLine /> : <FileText />}
              </Button>
            </Hint>
          )}
          {shown && tools}
        </>
      }
      status={
        !editor
          ? m.job__reference()
          : conflict
            ? m.job__unsaved()
            : locked || running
              ? m.gen__busy()
              : busy
                ? m.job__saving()
                : data
                  ? done || m.job__saved()
                  : saved.loading && m.job__loading()
      }
      notices={
        <>
          {notices}
          {conflict && (
            <div role="alert" className="flex basis-full flex-wrap items-center gap-2 text-sm">
              {m.job__conflict()}
              {mine && (
                <Button size="sm" onClick={saved.keepMine}>
                  {m.job__mine()}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
                {m.job__theirs()}
              </Button>
            </div>
          )}
          {error && (
            <div role="alert" className="flex basis-full flex-wrap items-center gap-2 text-sm">
              {problem(error, m.job__failure())}
              <Button size="sm" variant="outline" onClick={() => void saved.refetch()}>
                {m.job__retry()}
              </Button>
            </div>
          )}
        </>
      }
      review={
        shown ? (
          <div className="absolute inset-0 flex flex-col bg-background">
            {(running || failed) && (
              <p role="status" className="border-b px-3 py-2 text-sm">
                {running ? working : failed}
              </p>
            )}
            <div className="relative min-h-0 flex-1">
              {(!locked || result) && (
                <div hidden={!!cover} className="h-full">
                  <LiveEditor
                    key={editor.run + ':' + epoch}
                    {...editor}
                    kind={kind === 'letter' ? 'letter' : 'resume'}
                    onBusy={saved.setBusy}
                    locked={locked || !!conflict}
                    print={print}
                    onPrint={setPrint}
                    reuseKey={
                      editor.jobId &&
                      targetKey(
                        editor.jobId,
                        kind === 'letter' ? 'letter' : 'resume',
                        editor.region,
                      )
                    }
                    onReuse={bringUp}
                    onSelect={(ids) => {
                      select()
                      editor.onSelect?.(ids)
                    }}
                  />
                </div>
              )}
              {cover && <div className="absolute inset-0 overflow-auto bg-background">{cover}</div>}
            </div>
          </div>
        ) : undefined
      }
    >
      {children}
    </DocumentPane>
  )
}
