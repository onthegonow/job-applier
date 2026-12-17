import { SheetReview } from '@/components/editor/SheetReview'
import { useJob, useRequirements, ResumeChecklist } from '@/components/editor/Requirements'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeftRight, Undo2, Redo2 } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { desktop, usePendingEdit } from '@/lib/desktop'

const getPair = () => desktop.post('/editor/getComparison', {})
type Pair = Awaited<ReturnType<typeof getPair>>
type Region = 'eu' | 'us'
const labels = () => ({ us: m.job__us(), eu: m.job__eu(), original: m.job__original() })
export function HomePage() {
  const { id, picker } = useJob()
  const { items, fromSheet } = useRequirements(id)
  const [texts, setTexts] = useState({ us: '', eu: '' })
  const { data, error, refetch } = useQuery({
    queryKey: ['comparison'],
    queryFn: getPair,
    refetchOnWindowFocus: false,
  })
  const [selection, set] = useState<Pair>()
  const pair = selection ?? data
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [dirty, setDirty] = useState({ us: false, eu: false })
  const busy = dirty.us || dirty.eu || pending
  usePendingEdit(busy)
  if (!pair)
    return error ? (
      <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
    ) : (
      m.job__loading()
    )
  function select(next: Pair) {
    set(next)
    setPending(true)
    setFailed(false)
    void desktop
      .post('/editor/saveComparison', next)
      .catch(() => setFailed(true))
      .finally(() => setPending(false))
  }
  const swap = () => select({ ...pair, left: pair.right, right: pair.left })
  return (
    <div className="mx-auto max-w-screen-2xl">
      <div className="flex flex-wrap items-center gap-2 py-4">
        <h1 className="me-auto text-xl font-semibold">{m.nav__home()}</h1>
        {picker()}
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
      {id && <SheetReview />}
      <div className={pair.mode === 'both' ? 'grid gap-5 md:grid-cols-2' : 'mx-auto max-w-4xl'}>
        {(['left', 'right'] as const).map((side) => {
          const region = pair[side]
          if (pair.mode !== 'both' && pair.mode !== side) return null
          return (
            <section key={region} className="min-w-0">
              <div className="mb-2 flex items-center justify-between gap-2">
                <NativeSelect
                  value={region}
                  disabled={busy}
                  aria-label={side === 'left' ? m.job__left() : m.job__right()}
                  onChange={(e) => {
                    const selected = e.target.value as Pair['left']
                    if (selected === pair[side === 'left' ? 'right' : 'left']) swap()
                    else select({ ...pair, [side]: selected })
                  }}
                >
                  {Object.entries(labels()).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </NativeSelect>
                <span className="text-xs text-muted-foreground">
                  {region === 'original' ? m.job__read() : m.job__tip()}
                </span>
              </div>
              {region !== 'original' && (
                <ResumeChecklist
                  key={id}
                  region={region}
                  jobId={id}
                  busy={busy}
                  items={items}
                  text={texts[region]}
                  fromSheet={fromSheet}
                />
              )}
              {region === 'original' ? (
                <Original />
              ) : (
                <Draft
                  region={region}
                  onText={(text) =>
                    setTexts((prev) => (prev[region] === text ? prev : { ...prev, [region]: text }))
                  }
                  report={(value) =>
                    setDirty((old) => (old[region] === value ? old : { ...old, [region]: value }))
                  }
                />
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

function Original() {
  const { data, error } = useQuery({
    queryKey: ['original'],
    queryFn: () => desktop.post('/editor/getOriginalResume', {}),
  })
  return data ? (
    <img
      className="w-full rounded-md border shadow-sm"
      src={'data:image/png;base64,' + data.image}
      alt={m.job__original()}
    />
  ) : error ? (
    m.job__failure()
  ) : (
    m.job__loading()
  )
}

function Draft({
  region,
  report,
  onText,
}: {
  region: Region
  onText: (text: string) => void
  report: (changed: boolean) => void
}) {
  const changeText = useRef(onText)
  useEffect(() => {
    changeText.current = onText
  }, [onText])
  const frame = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<'loading' | 'saving' | 'saved' | 'failure' | 'conflict'>(
    'loading',
  )
  const [overflow, setOverflow] = useState(false)
  const actions = useRef<{
    resolve: (mine: boolean) => void
    undo: (redo: boolean) => void
    retry: () => void
    jump: (index: number) => void
  } | null>(null)
  const [epoch, reset] = useState(0)
  const dirty = useRef(false)
  useEffect(() => report(dirty.current), [report, status])
  useEffect(() => {
    const el = frame.current!
    const paper = el.parentElement!
    const read = () => desktop.post('/editor/getResume', { region })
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
              changes: Object.fromEntries(batch.map(([id, text]) => [id, [fields[id], text]])),
            })
          : await read()
        if (disposed) return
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
      jump(i) {
        el.contentDocument
          ?.querySelectorAll('header,.page>p,article,.page>section:last-child')
          [i]?.scrollIntoView({ block: 'center' })
      },
    }
    void read()
      .then((data) => {
        if (disposed) return
        fields = data.fields
        el.onload = () => {
          const doc = el.contentDocument!
          const style = doc.createElement('style')
          style.textContent =
            'html,body{overflow:hidden} [data-field]{cursor:text;white-space:pre-wrap} [data-field]:is(:focus,:hover){outline:1px dashed currentColor} [data-field]:empty:after{content:"＋"}'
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
  }, [region, epoch])
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-1">
        <Button size="sm" variant="ghost" onClick={() => actions.current?.undo(false)}>
          <Undo2 />
          {m.job__undo()}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => actions.current?.undo(true)}>
          <Redo2 />
          {m.job__redo()}
        </Button>
        <NativeSelect
          size="sm"
          aria-label={m.job__jump()}
          value=""
          onChange={(e) => actions.current?.jump(Number(e.target.value))}
        >
          <option value="" disabled>
            {m.job__jump()}
          </option>
          {[m.job__header(), m.job__summary(), m.job__experience(), m.job__education()].map(
            (value, i) => (
              <option key={value} value={i}>
                {value}
              </option>
            ),
          )}
        </NativeSelect>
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
          title={labels()[region]}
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
