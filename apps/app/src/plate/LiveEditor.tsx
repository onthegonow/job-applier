import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { usePaneScroll } from '@/lib/pane'
import { PdfPreview } from '@/components/editor/PdfPreview'
import { m } from '@/i18n/messages'
import { PlateWorkspace, type Entry, type PlateSnapshot } from './PlateWorkspace'
import { carryOwn, makeDocument, project, withoutMarks } from './model'
import { idOf } from './suggestion'
import { placesIn } from './fields'

type Props = Omit<
  ComponentProps<typeof PlateWorkspace>,
  'initial' | 'onSave' | 'pdf' | 'onRecord'
> & {
  jobId?: string
  fork?: string
  region: 'eu' | 'us' | 'eu-enterprise'
  run: string
  onBusy: (busy: boolean) => void
  /** Saves the document itself. Its markup is saved after it. */
  commit: (snapshot: PlateSnapshot, prior: string[]) => Promise<void>
  /** What the PDF is made of, and how. There is none of an empty document. */
  pdf?: { version: string; print: () => Promise<{ base64: string }> }
}
type Source = { version: string; snapshot: string; earlier?: string }
function restore(
  { snapshot, earlier }: Source,
  { fields, changes: given, html }: Pick<Props, 'fields' | 'changes' | 'html'>,
) {
  const raw = snapshot || earlier
  if (!raw) return
  const state = JSON.parse(raw) as PlateSnapshot
  const places = placesIn(html ?? '')
  const accepted = project(state.value, places).fields
  // External edits supersede markup. Never replace the canonical document on load.
  if (
    !snapshot ||
    [...Object.keys(accepted), ...Object.keys(fields)].some(
      (k) => (fields[k] ?? '') !== (accepted[k] ?? ''),
    )
  ) {
    if (!html) return
    // What the person suggested on a line that is still the same stays open.
    const order = Array.from(html.matchAll(/data-field="([^"]+)"/g), ([, field]) => field)
    const value = carryOwn(makeDocument(fields, given, order), state.value)
    const { authored, pending } = project(value)
    if (!authored.size) return
    const kept = JSON.stringify(value)
    const discussions = state.discussions.filter(({ id }) => kept.includes(id))
    // Those of the assistant on a line that the person is changing are left out.
    const left = given.filter((each) => !pending.has(idOf(each))).length
    const open = { changes: given, value, discussions, pending: [...pending], decided: {} }
    return { ...state, ...open, left }
  }
  const { changes = given } = state
  const value = withoutMarks(state.value, new Set(changes.map(idOf)))
  return { ...state, changes, value, pending: [...project(value).pending], left: 0 }
}
export function LiveEditor(props: Props) {
  const { jobId, fork, region, kind: document, run } = props
  const scope = { jobId, fork, region, document, run }
  const source = useQuery({
    queryKey: ['annotations', scope],
    queryFn: () => desktop.post('/editor/annotations', scope),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  })
  if (!source.data)
    return source.isError ? (
      <Button onClick={() => void source.refetch()}>{m.job__retry()}</Button>
    ) : (
      <p>{m.job__loading()}</p>
    )
  return <Session {...props} source={source.data} />
}
function Session({
  source,
  jobId,
  fork,
  region,
  run,
  onBusy,
  commit,
  pdf,
  ...editor
}: Props & { source: Source }) {
  const [initial] = useState(() => restore(source, editor))
  const [changes] = useState(initial?.changes ?? editor.changes)
  const [outdated] = useState((editor.outdated ?? 0) + (initial?.left ?? 0))
  const previous = useRef(initial?.pending ?? changes.map(idOf))
  const version = useRef(source.version)
  const [next, setNext] = useState<PlateSnapshot>()
  const [conflict, setConflict] = useState(false)
  // Kept until a save took them, so a save that is tried again sends them again.
  const entries = useRef<Entry[]>([])
  const scroll = usePaneScroll(['plate', jobId ?? fork, region, editor.kind].join(':'))
  const root = useRef<HTMLDivElement>(null)
  const { locked } = editor
  useEffect(
    () => scroll(root.current?.querySelector<HTMLElement>('[data-plate-scroll]') ?? null),
    [scroll],
  )
  const { mutate, isPending, isError, reset } = useMutation({
    mutationFn: async (snapshot: PlateSnapshot) => {
      await commit(snapshot, previous.current)
      previous.current = snapshot.pending
      const sent = entries.current
      const saved = await desktop.post('/editor/annotations', {
        document: editor.kind,
        jobId,
        fork,
        region,
        run,
        save: { version: version.current, snapshot: JSON.stringify(snapshot), entries: sent },
      })
      if (saved.conflict) {
        version.current = saved.version
        setConflict(true)
        return
      }
      version.current = saved.version
      entries.current = entries.current.filter((entry) => !sent.includes(entry))
      setNext((old) => (old === snapshot ? undefined : old))
    },
  })
  usePendingEdit(!!next)
  // Unlocked again, such as after a conflict was settled, it saves what is still open by itself.
  useEffect(() => {
    if (!locked) reset()
  }, [locked, reset])
  useEffect(() => {
    onBusy(!!next)
  }, [next, onBusy])
  // Taken off the page during a save, it would leave the page waiting for that save for good.
  useEffect(() => () => onBusy(false), [onBusy])
  useEffect(() => {
    if (!next || isError || isPending || conflict) return
    const timer = setTimeout(() => mutate(next), 300)
    return () => clearTimeout(timer)
  }, [next, isError, isPending, mutate, conflict])
  useEffect(() => {
    const element = root.current
    function saveShortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (next && !isPending && !conflict && !isError) mutate(next)
      }
    }
    element?.addEventListener('keydown', saveShortcut)
    return () => element?.removeEventListener('keydown', saveShortcut)
  }, [next, isPending, conflict, isError, mutate])
  return (
    <div ref={root} className="flex h-full min-h-0 flex-col">
      {isError && !locked && (
        <div role="alert">
          {m.job__failedSave()}
          <Button onClick={() => reset()}>{m.job__retry()}</Button>
        </div>
      )}
      {conflict && (
        <div role="alert">
          {m.job__conflict()}
          <Button onClick={() => setConflict(false)}>{m.job__mine()}</Button>
          <Button onClick={() => window.location.reload()}>{m.job__theirs()}</Button>
        </div>
      )}
      <PlateWorkspace
        {...editor}
        changes={changes}
        outdated={outdated}
        initial={initial}
        pdf={
          pdf && (
            <PdfPreview
              title={m.lab__print()}
              id={[editor.kind, jobId ?? fork ?? 'main', region].join(':')}
              version={next ? undefined : pdf.version}
              print={pdf.print}
            />
          )
        }
        onRecord={(added) => entries.current.push(...added)}
        onSave={setNext}
      />
    </div>
  )
}
