import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { usePaneScroll } from '@/lib/pane'
import { PdfPreview } from '@/components/editor/PdfPreview'
import { m } from '@/i18n/messages'
import { PlateWorkspace, type Entry, type PlateSnapshot } from './PlateWorkspace'
import { project, withoutMarks } from './model'

type Props = Omit<
  ComponentProps<typeof PlateWorkspace>,
  'initial' | 'onSave' | 'pdf' | 'onRecord'
> & {
  jobId?: string
  fork?: string
  region: 'eu' | 'us' | 'eu-enterprise'
  run: string
  onBusy: (busy: boolean) => void
  onEdit?: (snapshot: PlateSnapshot) => void
  commit?: (snapshot: PlateSnapshot, prior: string[]) => Promise<void>
}
function restore(raw: string, fields: Record<string, string>, changes: { field: string }[]) {
  if (!raw) return
  const state = JSON.parse(raw) as PlateSnapshot
  const accepted = project(state.value).fields
  // External edits supersede markup. Never replace the canonical document on load.
  if (
    [...Object.keys(accepted), ...Object.keys(fields)].some(
      (k) => (fields[k] ?? '') !== (accepted[k] ?? ''),
    )
  )
    return
  const value = withoutMarks(state.value, new Set(changes.map(({ field }) => field)))
  return { ...state, value, pending: [...project(value).pending] }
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
  onEdit,
  commit,
  ...editor
}: Props & { source: { version: string; snapshot: string } }) {
  const [initial] = useState(() => restore(source.snapshot, editor.fields, editor.changes))
  const [changes] = useState(editor.changes)
  const [outdated] = useState(editor.outdated)
  const previous = useRef(initial?.pending ?? changes.map((c) => c.field))
  const version = useRef(source.version)
  const [next, setNext] = useState<PlateSnapshot>()
  const [conflict, setConflict] = useState(false)
  // Kept until a save took them, so a save that is tried again sends them again.
  const entries = useRef<Entry[]>([])
  const scroll = usePaneScroll(['plate', jobId ?? fork, region, editor.kind].join(':'))
  const root = useRef<HTMLDivElement>(null)
  useEffect(
    () => scroll(root.current?.querySelector<HTMLElement>('[data-plate-scroll]') ?? null),
    [scroll],
  )
  const { mutate, isPending, isError, reset } = useMutation({
    mutationFn: async (snapshot: PlateSnapshot) => {
      await commit?.(snapshot, previous.current)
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
      {isError && (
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
          editor.kind === 'resume' &&
          editor.html && (
            <PdfPreview
              title={m.lab__print()}
              id={['resume', jobId ?? fork ?? 'main', region].join(':')}
              version={next ? undefined : editor.html}
              print={() =>
                desktop.post('/editor/previewResumePdf', {
                  jobId,
                  fork,
                  region,
                  fields: editor.fields,
                })
              }
            />
          )
        }
        onRecord={(added) => entries.current.push(...added)}
        onSave={(snapshot) => {
          onEdit?.(snapshot)
          setNext(snapshot)
        }}
      />
    </div>
  )
}
