import { createPortal } from 'react-dom'
import { Textarea } from '@project/blocks/ui/textarea'
import { ResumeGeneration, useResumeGeneration } from '@/components/editor/Generation'
import { initialMode, postingSide, withPosting } from '@/lib/comparison'
import { usePaneScroll } from '@/lib/pane'
import {
  AttributionProvider,
  useAttribution,
  type DocumentKind,
} from '@/components/editor/Attribution'
import { ResumeBusy, useJob } from '@/lib/tracker'
import { Comparison, DocumentPane, PostingPane, visibleSides } from '@/components/editor/Comparison'
import { useRequirements, ResumeChecklist } from '@/components/editor/Requirements'
import {
  type ReactNode,
  useContext,
  useLayoutEffect,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createEditHistory, historyShortcut } from '@/lib/edit-history'
import { HistoryButtons } from '@/components/editor/HistoryButtons'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { desktop, usePendingEdit } from '@/lib/desktop'

const getPair = (jobId?: string) => desktop.post('/editor/getComparison', { jobId })
type SavedComparison = Awaited<ReturnType<typeof getPair>>
type Pair = Omit<SavedComparison, 'branches'>
type Region = 'eu' | 'us'
export function HomePage() {
  const { id, job } = useJob()
  const name = job?.company.trim() ?? ''
  const company = /^[A-Z]{7,}$/.test(name) ? name.charAt(0) + name.slice(1).toLowerCase() : name
  return (
    <AttributionProvider step="resume" key={id} jobId={id}>
      <Editor id={id} company={company} />
    </AttributionProvider>
  )
}
function Editor({ id, company }: { id: string; company: string }) {
  const attribution = useAttribution()
  const jobId = id || undefined
  const client = useQueryClient()
  const { archive, items, fromSheet, error: requirementsError } = useRequirements(id)
  const [texts, setTexts] = useState<Record<string, { text: string; revision: string }>>({})
  const queryKey = ['comparison', id]
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: () => getPair(jobId),
    refetchOnWindowFocus: false,
  })
  const [selection, set] = useState<Pair>()
  const [previewPosting, setPreviewPosting] = useState(false)
  const savedPair = selection ?? (data && { ...data, mode: initialMode(data) })
  const pair = savedPair && (previewPosting ? withPosting(savedPair) : savedPair)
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
    client.setQueryData<SavedComparison>(queryKey, (prev) =>
      !prev || prev.branches.includes(r) ? prev : { ...prev, branches: [...prev.branches, r] },
    )
  }
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [dirty, setDirty] = useState({ us: false, eu: false })
  const busy = dirty.us || dirty.eu || pending
  const reportBusy = useContext(ResumeBusy)
  useLayoutEffect(() => {
    reportBusy(busy || !pair || !data)
    return () => reportBusy(false)
  }, [busy, pair, data, reportBusy])
  usePendingEdit(busy)
  if (!pair || !data)
    return error ? (
      <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
    ) : (
      m.job__loading()
    )
  function select(next: Pair) {
    const view = { left: next.left, right: next.right, mode: next.mode }
    setPreviewPosting(false)
    set(view)
    setPending(true)
    setFailed(false)
    void desktop
      .post('/editor/saveComparison', { jobId, view })
      .then((saved) =>
        client.setQueryData<SavedComparison>(queryKey, (prev) => prev && { ...prev, ...saved }),
      )
      .catch(() => setFailed(true))
      .finally(() => setPending(false))
  }
  const swap = () => select({ ...pair, left: pair.right, right: pair.left })
  const sides = visibleSides(pair.mode)
  const posting = postingSide(pair)
  const showingPosting = !!posting && sides.includes(posting)
  const togglePosting = () => {
    if (showingPosting && !previewPosting) {
      set({ ...pair, mode: initialMode(pair) })
    } else {
      setPreviewPosting(!previewPosting)
    }
  }
  const drafts = sides.map((side) => pair[side]).filter((key) => key !== 'posting')
  return (
    <Comparison
      showingPosting={showingPosting}
      togglePosting={id ? togglePosting : undefined}
      busy={busy}
      mode={pair.mode}
      actions={
        requirementsError ? (
          <span role="alert">{m.run__requirementsError()}</span>
        ) : (
          failed && <span role="alert">{m.job__failure()}</span>
        )
      }
      onSwap={swap}
      onMode={(mode) => select({ ...pair, mode })}
      coverage={
        !id ? (
          <span className="me-auto text-xs text-muted-foreground">{m.job__masterEdit()}</span>
        ) : (
          drafts.length > 0 && (
            <div
              className={
                drafts.length === 2
                  ? 'order-last grid min-w-0 basis-full gap-3 md:grid-cols-2'
                  : 'contents'
              }
            >
              {drafts.map((key) => (
                <ResumeChecklist
                  key={key}
                  title={drafts.length === 2 ? options.get(key) : undefined}
                  region={key}
                  jobId={id}
                  busy={busy}
                  items={items}
                  text={texts[key]?.text ?? ''}
                  revision={texts[key]?.revision}
                  fromSheet={fromSheet}
                />
              ))}
            </div>
          )
        )
      }
    >
      {sides.map((side) => {
        const key = pair[side]
        const region = key.startsWith('us') ? 'us' : 'eu'
        const readOnly = key !== region
        const picker = (
          <NativeSelect
            size="sm"
            value={key}
            disabled={busy}
            aria-label={side === 'left' ? m.job__left() : m.job__right()}
            onChange={(e) => {
              attribution.select()
              const selected = e.target.value as Pair['left']
              if (selected === pair[side === 'left' ? 'right' : 'left']) swap()
              else select({ ...pair, [side]: selected })
            }}
          >
            {Array.from(options).map(([key, title]) => (
              <NativeSelectOption key={key} value={key}>
                {title}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )
        return key === 'posting' ? (
          <PostingPane key={key} picker={picker} archive={archive} />
        ) : (
          <Draft
            kind={key}
            text={texts[key]?.text}
            key={key}
            picker={picker}
            region={region}
            title={options.get(key)!}
            jobId={readOnly ? undefined : jobId}
            readOnly={readOnly}
            onBranch={() => markBranch(region)}
            onText={(text, revision) =>
              setTexts((prev) =>
                prev[key]?.text === text && prev[key]?.revision === revision
                  ? prev
                  : { ...prev, [key]: { text, revision } },
              )
            }
            report={(value) => {
              if (!readOnly)
                setDirty((old) => (old[region] === value ? old : { ...old, [region]: value }))
            }}
          />
        )
      })}
    </Comparison>
  )
}

function Draft({
  kind,
  text,
  picker,
  region,
  title,
  jobId,
  readOnly,
  onBranch,
  report,
  onText,
}: {
  kind: DocumentKind
  text?: string
  picker: ReactNode
  region: Region
  title: string
  jobId?: string
  readOnly: boolean
  onBranch: () => void
  onText: (text: string, revision: string) => void
  report: (changed: boolean) => void
}) {
  const changeText = useRef(onText)
  const branch = useRef(onBranch)
  useEffect(() => {
    changeText.current = onText
    branch.current = onBranch
  }, [onText, onBranch])
  const frame = useRef<HTMLIFrameElement>(null)
  const [fieldsUI, renderFields] = useState<ReactNode>(null)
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
  const [version, setVersion] = useState('')
  const generation = useResumeGeneration(
    readOnly ? '' : (jobId ?? ''),
    region === 'eu' ? 'EU' : 'US',
    version,
  )
  const generating = generation.state.locked
  useEffect(() => {
    if (generation.state.applying) actions.current?.retry()
  }, [generation.state.applying])
  const dirty = useRef(false)
  const { paneKey } = useAttribution()
  const scroll = usePaneScroll(paneKey + ':' + kind)
  const bindFrame = useCallback(
    (node: HTMLIFrameElement | null) => {
      frame.current = node
      return scroll(node)
    },
    [scroll],
  )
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
    let revision = ''
    let conflicts: string[] = []
    const nodes = new Map<string, HTMLElement>()
    const history = createEditHistory()
    const changes = new Map<string, string>()
    let timer: number
    function fit() {
      const doc = el.contentDocument
      const page = doc?.querySelector('.page')
      if (!doc || !page || disposed) return
      changeText.current((page as HTMLElement).innerText, changes.size ? '' : revision)
      const end =
        (page.lastElementChild?.getBoundingClientRect().bottom ?? 0) -
        page.getBoundingClientRect().top
      // Keep print layout at its native width while matching the visible posting viewport.
      const scale = paper.clientWidth / 816
      if (!scale) return
      el.style.height = paper.clientHeight / scale + 'px'
      el.style.transform = 'scale(' + scale + ')'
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
        revision = data.version
        setVersion(revision)
        if (data.branched) branch.current()
        conflicts = data.conflicts
        if (!conflicts.length)
          for (const [id, value] of batch) if (changes.get(id) === value) changes.delete(id)
        // An external edit can add a bullet with a new field. Rebuild the iframe
        // only after local edits have been committed and the caret has left it.
        const keys = Object.keys(data.fields)
        if (keys.length !== nodes.size || keys.some((key) => !nodes.has(key))) {
          if (
            !changes.size &&
            !composing &&
            !conflicts.length &&
            !el.contentDocument?.activeElement?.closest('[contenteditable]')
          ) {
            dirty.current = false
            reset((v) => v + 1)
            return
          }
        }
        for (const [id, node] of nodes) {
          if (
            Object.hasOwn(data.fields, id) &&
            !changes.has(id) &&
            !composing &&
            node.textContent !== data.fields[id]
          )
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
      const step = history.revert(forward, (key) => nodes.get(key)?.textContent)
      if (!step) return
      const node = nodes.get(step.key)!
      node.textContent = step.value
      queue(step.key, step.value)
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
        revision = data.version
        setVersion(revision)
        if (data.branched) branch.current()
        fields = data.fields
        el.onload = () => {
          const doc = el.contentDocument!
          const style = doc.createElement('style')
          style.textContent = readOnly
            ? 'html{overflow-x:hidden;overflow-y:auto} [data-field]{white-space:pre-wrap}'
            : 'html{overflow-x:hidden;overflow-y:auto} [data-slot=textarea]{cursor:text;white-space:pre-wrap} [data-slot=textarea]:is(:focus,:hover){outline:1px dashed currentColor} [data-slot=textarea]:empty:after{content:"＋"}'
          doc.head.append(style)
          // Contact details are editable fields in this preview. Export uses the original links.
          doc.querySelectorAll('a[href]').forEach((a) => a.removeAttribute('href'))
          doc.addEventListener('keydown', (e) => {
            if (doc.querySelector('[data-attributing]')) return
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              ;(e.target as HTMLElement).blur()
            }
            historyShortcut(e, revert)
          })
          const slots = Array.from(doc.querySelectorAll<HTMLElement>('[data-field]'))
          function ready() {
            if (disposed || nodes.size !== slots.length) return
            observer.observe(paper)
            fit()
            setStatus('saved')
          }
          if (readOnly) {
            for (const slot of slots) nodes.set(slot.dataset.field!, slot)
            ready()
            return
          }
          renderFields(
            slots.map((slot, i) => {
              const key = slot.dataset.field!
              slot.replaceChildren()
              return createPortal(
                <Textarea
                  asChild
                  aria-label={m.job__resumeField({ number: i + 1 })}
                  ref={(node) => {
                    if (!node) {
                      nodes.delete(key)
                      return
                    }
                    node.textContent = fields[key]
                    nodes.set(key, node)
                    ready()
                  }}
                  onCompositionStart={() => {
                    composing = true
                  }}
                  onCompositionEnd={(e) => {
                    composing = false
                    queue(key, e.currentTarget.innerText)
                  }}
                  onInput={(e) => {
                    const next = e.currentTarget.innerText,
                      old = changes.get(key) ?? fields[key]
                    history.record(key, old, next)
                    queue(key, next)
                  }}
                  onBlur={() => void sync()}
                >
                  <span />
                </Textarea>,
                slot,
                key,
              )
            }),
          )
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
    <DocumentPane
      kind={kind}
      text={text}
      toolbar={
        <>
          {picker}
          {jobId && !readOnly && !!version && (
            <ResumeGeneration {...generation} disabled={status !== 'saved'} />
          )}
          <span className="sr-only">{readOnly ? m.job__reference() : m.job__tip()}</span>
          {!readOnly && (
            <HistoryButtons
              disabled={generating}
              revert={(forward) => actions.current?.undo(forward)}
            />
          )}
          <span
            className="ms-auto text-xs text-muted-foreground"
            title={readOnly ? m.job__reference() : m.job__tip()}
            role="status"
          >
            {generating && status === 'saved'
              ? m.gen__busy()
              : readOnly && status === 'saved'
                ? m.job__reference()
                : m[`job__${status}`]()}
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
        </>
      }
    >
      <iframe
        inert={generating}
        aria-busy={generating}
        title={title}
        ref={bindFrame}
        sandbox="allow-same-origin"
        width="816"
        height="1056"
        className="absolute origin-top-left border-0"
      />
      {fieldsUI}
    </DocumentPane>
  )
}
