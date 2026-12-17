import { useJob } from '@/lib/tracker'
import { SheetReview } from '@/components/editor/SheetReview'
import { useRequirements, ResumeChecklist } from '@/components/editor/Requirements'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Undo2, Redo2 } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { desktop, usePendingEdit } from '@/lib/desktop'

const getPair = (jobId?: string) => desktop.post('/editor/getComparison', { jobId })
type Comparison = Awaited<ReturnType<typeof getPair>>
type Pair = Omit<Comparison, 'branches'>
type Region = 'eu' | 'us'
export function HomePage() {
  const { id, job } = useJob()
  const name = job?.company.trim() ?? ''
  const company = /^[A-Z]{7,}$/.test(name) ? name.charAt(0) + name.slice(1).toLowerCase() : name
  return <Editor key={id} id={id} company={company} />
}
function Editor({ id, company }: { id: string; company: string }) {
  const jobId = id || undefined
  const client = useQueryClient()
  const { archive, items, fromSheet } = useRequirements(id)
  const [texts, setTexts] = useState<Record<string, string>>({})
  const queryKey = ['comparison', id]
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: () => getPair(jobId),
    refetchOnWindowFocus: false,
  })
  const [selection, set] = useState<Pair>()
  const pair = selection ?? data
  const options = new Map<Pair['left'], string>()
  if (id) options.set('posting', m.job__description())
  for (const r of ['us', 'eu'] as const) {
    const title = r === 'us' ? m.job__us() : m.job__eu()
    if (data?.branches.includes(r)) {
      options.set((r + '-main') as Pair['left'], title)
      options.set(r, m.job__branch({ region: r.toUpperCase(), company }))
    } else options.set(r, title)
  }
  function markBranch(r: Region) {
    client.setQueryData<Comparison>(queryKey, (prev) =>
      !prev || prev.branches.includes(r) ? prev : { ...prev, branches: [...prev.branches, r] },
    )
  }
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [dirty, setDirty] = useState({ us: false, eu: false })
  const busy = dirty.us || dirty.eu || pending
  usePendingEdit(busy)
  if (!pair || !data)
    return error ? (
      <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
    ) : (
      m.job__loading()
    )
  function select(next: Pair) {
    const view = { left: next.left, right: next.right, mode: next.mode }
    set(view)
    setPending(true)
    setFailed(false)
    void desktop
      .post('/editor/saveComparison', { jobId, view })
      .then((saved) =>
        client.setQueryData<Comparison>(queryKey, (prev) => prev && { ...prev, ...saved }),
      )
      .catch(() => setFailed(true))
      .finally(() => setPending(false))
  }
  const swap = () => select({ ...pair, left: pair.right, right: pair.left })
  return (
    <div className="mx-auto max-w-screen-2xl">
      <div className="flex flex-wrap items-center gap-2 py-4">
        <h1 className="me-auto text-xl font-semibold">{m.nav__home()}</h1>

        {failed && <span role="alert">{m.job__failure()}</span>}
        <Button size="sm" variant="outline" onClick={swap} disabled={busy}>
          <ArrowLeftRight />
          {m.job__swap()}
        </Button>
        <NativeSelect
          size="sm"
          aria-label={m.job__both()}
          disabled={busy}
          value={pair.mode}
          onChange={(e) => select({ ...pair, mode: e.target.value as Pair['mode'] })}
        >
          {(['both', 'left', 'right'] as const).map((key) => (
            <option key={key} value={key}>
              {m[`job__${key}`]()}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{id ? m.job__onSave({ company }) : m.job__masterEdit()}</span>
        {id && <SheetReview />}
      </div>
      <div className={pair.mode === 'both' ? 'grid gap-5 md:grid-cols-2' : 'mx-auto max-w-4xl'}>
        {(['left', 'right'] as const).map((side) => {
          const key = pair[side]
          const region = key.startsWith('us') ? 'us' : 'eu'
          const readOnly = key !== region
          if (pair.mode !== 'both' && pair.mode !== side) return null
          return (
            <section
              key={key}
              className={key === 'posting' ? 'min-w-0 md:sticky md:top-2 md:self-start' : 'min-w-0'}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <NativeSelect
                  value={key}
                  disabled={busy}
                  aria-label={side === 'left' ? m.job__left() : m.job__right()}
                  onChange={(e) => {
                    const selected = e.target.value as Pair['left']
                    if (selected === pair[side === 'left' ? 'right' : 'left']) swap()
                    else select({ ...pair, [side]: selected })
                  }}
                >
                  {Array.from(options).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </NativeSelect>
                <span className="text-xs text-muted-foreground">
                  {key === 'posting' ? null : readOnly ? m.job__reference() : m.job__tip()}
                </span>
              </div>
              {key === 'posting' ? (
                archive.data ? (
                  <iframe
                    title={m.job__archive()}
                    srcDoc={archive.data.html}
                    sandbox="allow-same-origin"
                    className="h-128 w-full rounded-lg border bg-background shadow-sm md:h-full md:min-h-96"
                    onLoad={(event) =>
                      event.currentTarget.contentDocument?.addEventListener('click', (ev) => {
                        if ((ev.target as Element).closest('a')) ev.preventDefault()
                      })
                    }
                  />
                ) : archive.error ? (
                  m.job__archiveError()
                ) : (
                  m.job__loading()
                )
              ) : (
                <>
                  {id && (
                    <ResumeChecklist
                      region={key}
                      jobId={id}
                      busy={busy}
                      items={items}
                      text={texts[key] ?? ''}
                      fromSheet={fromSheet}
                    />
                  )}
                  <Draft
                    region={region}
                    title={options.get(key)!}
                    jobId={readOnly ? undefined : jobId}
                    readOnly={readOnly}
                    onBranch={() => markBranch(region)}
                    onText={(text) =>
                      setTexts((prev) => (prev[key] === text ? prev : { ...prev, [key]: text }))
                    }
                    report={(value) => {
                      if (!readOnly)
                        setDirty((old) =>
                          old[region] === value ? old : { ...old, [region]: value },
                        )
                    }}
                  />
                </>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

function Draft({
  region,
  title,
  jobId,
  readOnly,
  onBranch,
  report,
  onText,
}: {
  region: Region
  title: string
  jobId?: string
  readOnly: boolean
  onBranch: () => void
  onText: (text: string) => void
  report: (changed: boolean) => void
}) {
  const changeText = useRef(onText)
  const branch = useRef(onBranch)
  useEffect(() => {
    changeText.current = onText
    branch.current = onBranch
  }, [onText, onBranch])
  const frame = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<'loading' | 'saving' | 'saved' | 'failure' | 'conflict'>(
    'loading',
  )
  const [overflow, setOverflow] = useState(false)
  const actions = useRef<{
    resolve: (mine: boolean) => void
    undo: (redo: boolean) => void
    retry: () => void
  } | null>(null)
  const [epoch, reset] = useState(0)
  const dirty = useRef(false)
  useEffect(() => report(dirty.current), [report, status])
  useEffect(() => {
    const el = frame.current!
    const paper = el.parentElement!
    const read = () => desktop.post('/editor/getResume', { region, jobId })
    let disposed = false,
      working = false,
      blocked = false,
      composing = false
    let fields: Record<string, string> = {}
    let conflicts: string[] = []
    const nodes = new Map<string, HTMLElement>()
    type Edit = { key: string; old: string; next: string }
    const undo: Edit[] = [],
      redo: Edit[] = []
    const changes = new Map<string, string>()
    let timer: number
    function fit() {
      const doc = el.contentDocument
      const page = doc?.querySelector('.page')
      if (!doc || !page || disposed) return
      changeText.current((page as HTMLElement).innerText)
      const end = page.lastElementChild?.getBoundingClientRect().bottom ?? 0
      const scale = paper.clientWidth / 816
      const height = Math.ceil(Math.max(1056, end + 8))
      el.style.height = height + 'px'
      el.style.transform = 'scale(' + scale + ')'
      paper.style.height = height * scale + 'px'
      setOverflow(
        end > 1050 ||
          Array.from(
            doc.querySelectorAll('li,.heading,.details,.links,article,header,section,p'),
          ).some((node) => node.scrollWidth > node.clientWidth + 1),
      )
    }
    const observer = new ResizeObserver(fit)
    function queue(key: string, value: string) {
      changes.set(key, value)
      dirty.current = true
      if (!blocked) setStatus('saving')
      clearTimeout(timer)
      timer = window.setTimeout(() => void sync(), 450)
      fit()
    }
    async function sync() {
      if (working || blocked || composing || disposed || !nodes.size) return
      const batch = Array.from(changes)
      working = true
      try {
        const data = batch.length
          ? await desktop.post('/editor/saveResume', {
              region,
              jobId,
              changes: Object.fromEntries(batch.map(([id, text]) => [id, [fields[id], text]])),
            })
          : await read()
        if (disposed) return
        if (data.branched) branch.current()
        conflicts = data.conflicts
        if (!conflicts.length)
          for (const [id, value] of batch) if (changes.get(id) === value) changes.delete(id)
        for (const [id, node] of nodes) {
          if (!changes.has(id) && !composing && node.textContent !== data.fields[id])
            node.textContent = data.fields[id]
        }
        fields = data.fields
        dirty.current = changes.size > 0
        blocked = !!conflicts.length
        setStatus(blocked ? 'conflict' : dirty.current ? 'saving' : 'saved')
        fit()
        if (dirty.current && !blocked) timer = window.setTimeout(() => void sync(), 300)
      } catch {
        if (!disposed) setStatus('failure')
      } finally {
        working = false
      }
    }
    function revert(forward: boolean) {
      const step = (forward ? redo : undo).pop()
      if (!step) return
      const node = nodes.get(step.key)!
      if (node.textContent !== (forward ? step.old : step.next)) return
      const value = forward ? step.next : step.old
      node.textContent = value
      queue(step.key, value)
      ;(forward ? undo : redo).push(step)
      node.focus()
    }
    actions.current = {
      resolve(mine) {
        if (!mine)
          for (const id of conflicts) {
            changes.delete(id)
            nodes.get(id)!.textContent = fields[id]
          }
        blocked = false
        void sync()
      },
      undo: revert,
      retry() {
        if (nodes.size) void sync()
        else reset((v) => v + 1)
      },
    }
    void read()
      .then((data) => {
        if (disposed) return
        if (data.branched) branch.current()
        fields = data.fields
        el.onload = () => {
          const doc = el.contentDocument!
          const style = doc.createElement('style')
          style.textContent = readOnly
            ? 'html,body{overflow:hidden} [data-field]{white-space:pre-wrap}'
            : 'html,body{overflow:hidden} [data-field]{cursor:text;white-space:pre-wrap} [data-field]:is(:focus,:hover){outline:1px dashed currentColor} [data-field]:empty:after{content:"＋"}'
          doc.head.append(style)
          doc.addEventListener('click', (event) => {
            if ((event.target as Element).closest('a')) event.preventDefault()
          })
          doc.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              ;(e.target as HTMLElement).blur()
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
              e.preventDefault()
              revert(e.shiftKey)
            }
          })
          for (const node of doc.querySelectorAll<HTMLElement>('[data-field]')) {
            const key = node.dataset.field!
            nodes.set(key, node)
            if (readOnly) continue
            node.contentEditable = 'plaintext-only'
            node.addEventListener('compositionstart', () => {
              composing = true
            })
            node.addEventListener('compositionend', () => {
              composing = false
              queue(key, node.innerText)
            })
            node.oninput = () => {
              const next = node.innerText,
                old = changes.get(key) ?? fields[key]
              undo.push({ key, old, next })
              redo.length = 0
              queue(key, next)
            }
            node.onblur = () => void sync()
          }
          observer.observe(paper)
          fit()
          setStatus('saved')
        }
        el.srcdoc = data.html
      })
      .catch(() => {
        if (!disposed) setStatus('failure')
      })
    const interval = window.setInterval(() => {
      if (!document.hidden) void sync()
    }, 4500)
    return () => {
      disposed = true
      clearInterval(interval)
      clearTimeout(timer)
      observer.disconnect()
      el.onload = null
    }
  }, [region, jobId, readOnly, epoch])
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-1">
        {!readOnly && (
          <>
            <Button size="sm" variant="ghost" onClick={() => actions.current?.undo(false)}>
              <Undo2 />
              {m.job__undo()}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => actions.current?.undo(true)}>
              <Redo2 />
              {m.job__redo()}
            </Button>
          </>
        )}
        <span className="ms-auto text-xs text-muted-foreground" role="status">
          {m[`job__${status}`]()}
        </span>
        {status === 'failure' && (
          <Button onClick={() => actions.current?.retry()}>{m.job__retry()}</Button>
        )}
        {status === 'conflict' && (
          <>
            <Button onClick={() => actions.current?.resolve(true)}>{m.job__mine()}</Button>
            <Button onClick={() => actions.current?.resolve(false)}>{m.job__theirs()}</Button>
          </>
        )}
        {overflow && <span className="text-sm text-destructive">{m.job__overflow()}</span>}
      </div>
      <div className="relative overflow-hidden rounded-md border shadow-sm">
        <iframe
          title={title}
          ref={frame}
          sandbox="allow-same-origin"
          width="816"
          height="1056"
          className="absolute origin-top-left border-0"
        />
      </div>
    </>
  )
}
