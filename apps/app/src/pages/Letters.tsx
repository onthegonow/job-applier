import { AttributionProvider, useAttribution } from '@/components/editor/Attribution'
import { CompanyLink } from '@/components/CompanySheet'
import { useJob } from '@/lib/tracker'
import {
  Comparison,
  DocumentPane,
  PostingPane,
  visibleSides,
  type ComparisonMode,
} from '@/components/editor/Comparison'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileDown, RefreshCw } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { Textarea } from '@project/blocks/ui/textarea'
import { m } from '@/i18n/messages'
import { desktop, usePendingEdit } from '@/lib/desktop'
import {
  useRequirements,
  useAssessment,
  CoveragePanel,
  type Finding,
} from '@/components/editor/Requirements'

type Region = 'EU' | 'US'
const open = (id: string, region: Region) =>
  desktop.post('/editor/editCoverLetter', { action: 'open', id, region })
type Draft = Awaited<ReturnType<typeof open>>
type Override = { quote: string; status: Finding['status']; context: string }
type Mode = 'citation' | 'edit' | 'preview'

export function Letters() {
  const { id, job } = useJob()
  if (job?.cover !== 'allowed')
    return (
      <p role="status" className="mx-auto max-w-2xl p-8 text-muted-foreground">
        {job?.cover === 'unknown' ? m.flow__unknown() : m.flow__skip()}
      </p>
    )
  return (
    <AttributionProvider key={id} jobId={id}>
      <Letter id={id} initial={job.region} />
    </AttributionProvider>
  )
}
function Letter({ id, initial }: { id: string; initial: string }) {
  const attribution = useAttribution()
  const marking = attribution.active?.kind === 'letter'
  const [layout, setLayout] = useState<ComparisonMode>('both')
  const [swapped, swap] = useState(false)
  const { archive, items, fromSheet } = useRequirements(id)
  const [region, choose] = useState(initial as Region | '')
  const first = useQuery({
    queryKey: ['letter', id, region],
    queryFn: () => open(id, region as Region),
    enabled: !!region,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const [saved, save] = useState<Draft>()
  const [edit, write] = useState<string>()
  const draft = saved ?? first.data
  const text = edit ?? draft?.text ?? ''
  const [mode, view] = useState<Mode>('citation')
  const [img, preview] = useState('')
  const [working, setWorking] = useState(false)
  const [failure, fail] = useState('')
  const [exported, done] = useState(false)
  const [review, toggle] = useState(true)
  const [active, focus] = useState(0)
  const source = useRef<HTMLIFrameElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [manual, override] = useState<Record<string, Override>>({})
  const [ready, loaded] = useState(0)
  const dirty = !!draft && text !== draft.text
  usePendingEdit(dirty || working)
  useEffect(() => {
    if (!dirty || working || !draft || failure) return
    const timeout = window.setTimeout(() => {
      setWorking(true)
      void desktop
        .post('/editor/editCoverLetter', {
          id,
          region: draft.region,
          action: 'save',
          version: draft.version,
          text,
        })
        .then(save)
        .catch(() => fail(m.job__failedSave()))
        .finally(() => setWorking(false))
    }, 550)
    return () => clearTimeout(timeout)
  }, [dirty, working, draft, text, id, failure])
  const assessment = useAssessment(id, 'letter', text, items, dirty || working)
  const rows = useMemo(
    () =>
      assessment.rows.map((row) => {
        const correction = manual[row.text]
        if (!correction || (!text.split('\n').includes(correction.context) && correction.quote))
          return row
        const start = text.indexOf(correction.quote)
        if (start < 0) return row
        return {
          ...row,
          status: correction.status,
          reason: m.job__custom(),
          refs: correction.quote
            ? [{ quote: correction.quote, start, end: start + correction.quote.length }]
            : [],
        }
      }),
    [assessment.rows, text, manual],
  )
  const selected = rows.find((row) => row.number === active)
  const [missing, markMissing] = useState(false)
  const quote = selected?.quote
  useEffect(() => {
    const doc = source.current?.contentDocument
    const article = doc?.querySelector('article')
    if (!doc || !article) return
    doc.getSelection()?.removeAllRanges()
    if (!quote) return
    const walker = doc.createTreeWalker(article, NodeFilter.SHOW_TEXT)
    const positions: { node: Node; offset: number }[] = []
    let plain = ''
    while (walker.nextNode()) {
      const node = walker.currentNode
      for (let i = 0; i < (node.nodeValue?.length ?? 0); i++) {
        const c = node.nodeValue![i]
        if (/\s/.test(c)) continue
        plain += c
        positions.push({ node, offset: i })
      }
    }
    const phrase = quote.replace(/\s/g, '')
    const start = plain.indexOf(phrase)
    const first = positions[start],
      last = positions[start + phrase.length - 1]
    const missingFrame = requestAnimationFrame(() => markMissing(!first || !last))
    if (!first || !last) return () => cancelAnimationFrame(missingFrame)
    const range = doc.createRange()
    range.setStart(first.node, first.offset)
    range.setEnd(last.node, last.offset + 1)
    doc.getSelection()?.addRange(range)
    const rect = range.getBoundingClientRect()
    doc.defaultView?.scrollBy(0, rect.top - 100)
    return () => cancelAnimationFrame(missingFrame)
  }, [quote, ready])

  function assess(status?: Finding['status']) {
    if (!selected) return
    const next = { ...manual }
    if (!status) delete next[selected.text]
    else {
      const node = field.current
      const quote =
        status === 'missing'
          ? ''
          : (node?.value.slice(node.selectionStart, node.selectionEnd).trim() ?? '')
      const context = text.split('\n').find((line) => line.includes(quote))
      if (status !== 'missing' && (!quote || !context)) {
        window.alert(m.job__selectText())
        return
      }
      next[selected.text] = { quote, context: context ?? '', status }
    }
    override(next)
    view('citation')
  }
  async function run(action: 'generate' | 'export' | 'preview', newRegion?: Region) {
    if (!draft || dirty || working) return
    if (action === 'generate' && !window.confirm(m.job__replace())) return
    attribution.select()
    setWorking(true)
    fail('')
    done(false)
    try {
      if (action === 'generate') {
        const result = await desktop.post('/editor/editCoverLetter', {
          action,
          id,
          version: draft.version,
          region: newRegion ?? draft.region,
        })
        save(result)
        write(undefined)
        override({})
        view('citation')
      } else {
        const result = await desktop.post('/editor/printCoverLetter', {
          action,
          id,
          version: draft.version,
        })
        if (action === 'preview') {
          preview(result.base64)
          view('preview')
        } else {
          const a = document.createElement('a')
          a.href = 'data:application/pdf;base64,' + result.base64
          a.download = draft.contact.name.replace(/\s+/g, '-') + '-Cover-Letter.pdf'
          a.click()
          done(true)
        }
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : m.job__failure())
    } finally {
      setWorking(false)
    }
  }
  const chooseRow = (number: number) => {
    attribution.select()
    focus(number)
    toggle(false)
    view('citation')
  }
  const disabled = working || dirty
  const postingSide = swapped ? 'right' : 'left'
  const panes = visibleSides(layout)
  return (
    <Comparison
      busy={disabled}
      hasJob
      mode={layout}
      onMode={setLayout}
      onSwap={() => swap((prev) => !prev)}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            size="sm"
            value={draft?.region ?? region}
            disabled={disabled}
            aria-label={m.job__region()}
            onChange={(event) => {
              const choice = event.target.value as Region
              if (draft) void run('generate', choice)
              else choose(choice)
            }}
          >
            {!draft && !region && (
              <option disabled value="">
                {m.job__select()}
              </option>
            )}
            {(['EU', 'US'] as const).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </NativeSelect>
          {draft && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => void run('generate')}
              >
                <RefreshCw />
                {m.job__regenerate()}
              </Button>
              <Button
                size="sm"
                disabled={disabled || draft.stale}
                onClick={() => void run('export')}
              >
                <FileDown />
                {m.job__export()}
              </Button>
            </>
          )}
        </div>
      }
      coverage={
        draft && (
          <>
            <CoveragePanel
              kind="letter"
              onBegin={() => {
                if (layout === postingSide) setLayout(postingSide === 'left' ? 'right' : 'left')
                focus(0)
              }}
              rows={rows}
              fromSheet={fromSheet}
              review={review}
              controls={assessment.controls}
              onSelect={chooseRow}
              toggle={() => {
                toggle(!review)
                focus(0)
              }}
            >
              {selected && (
                <div className="requirement-detail order-last min-w-0 basis-full max-h-52 space-y-2 overflow-auto border-t pt-2 text-sm">
                  <strong>
                    {selected.number} · {m[`job__${selected.status}`]()}
                  </strong>
                  <blockquote>{selected.quote}</blockquote>
                  <p className="text-xs text-muted-foreground">{selected.reason}</p>
                  {missing && <p>{m.job__sourceMissing()}</p>}
                  <div className="flex flex-wrap gap-2">
                    {mode !== 'edit' ? (
                      <Button size="sm" variant="outline" onClick={() => view('edit')}>
                        {m.job__manual()}
                      </Button>
                    ) : (
                      <>
                        <Button size="sm" onClick={() => assess('covered')}>
                          {m.job__mark()}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => assess('partial')}>
                          {m.job__some()}
                        </Button>
                      </>
                    )}
                    <Button size="sm" variant="outline" onClick={() => assess('missing')}>
                      {m.job__miss()}
                    </Button>
                    {manual[selected.text] && (
                      <Button size="sm" variant="outline" onClick={() => assess()}>
                        {m.job__clear()}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        focus(0)
                        toggle(true)
                      }}
                    >
                      {m.job__close()}
                    </Button>
                  </div>
                </div>
              )}
            </CoveragePanel>
            {draft.stale && (
              <p className="order-last basis-full" role="status">
                {m.job__stale()}
              </p>
            )}
            {failure && (
              <p role="alert" className="order-last basis-full text-sm text-destructive">
                {failure} {dirty && m.job__unsavedLetter()}
                <Button size="sm" variant="outline" onClick={() => fail('')}>
                  {m.job__retry()}
                </Button>
              </p>
            )}
          </>
        )
      }
    >
      {panes.map((side) =>
        side === postingSide ? (
          <PostingPane
            key="posting"
            archive={archive}
            source={source}
            onReady={() => loaded((n) => n + 1)}
          />
        ) : (
          <DocumentPane
            key="letter"
            kind="letter"
            text={text}
            toolbar={
              draft && (
                <>
                  {(['citation', 'edit', 'preview'] as const).map((tab) => (
                    <Button
                      key={tab}
                      variant={mode === tab ? 'secondary' : 'ghost'}
                      size="sm"
                      aria-pressed={mode === tab}
                      disabled={tab === 'preview' && disabled}
                      onClick={() => {
                        attribution.select()
                        if (tab === 'preview') void run('preview')
                        else view(tab)
                      }}
                    >
                      {m[`job__${tab}`]()}
                    </Button>
                  ))}
                  <span className="ms-auto text-xs text-muted-foreground">
                    {m.job__count({ count: text.match(/\S+/g)?.length ?? 0 })}
                  </span>
                  <span role="status" className="ms-2 text-xs text-muted-foreground">
                    {working
                      ? m.job__saving()
                      : dirty
                        ? m.job__unsaved()
                        : exported
                          ? m.job__prepared()
                          : m.job__saved()}
                  </span>
                </>
              )
            }
          >
            <div className="absolute inset-0 overflow-auto">
              {!region && <p>{m.job__choose()}</p>}
              {first.error && (
                <p role="alert">
                  {first.error.message}
                  <Button variant="outline" onClick={() => void first.refetch()}>
                    {m.job__retry()}
                  </Button>
                </p>
              )}
              {!!region && first.isPending && <p>{m.job__loading()}</p>}

              {draft && (
                <>
                  {!marking && mode === 'preview' ? (
                    <img
                      src={'data:image/png;base64,' + img}
                      alt={m.job__preview()}
                      className="w-full"
                    />
                  ) : (
                    <div className="space-y-5 p-6 xl:p-10">
                      <div className="border-b pb-3">
                        <h3 className="text-xl font-semibold">{draft.contact.name}</h3>
                        <div className="text-sm text-muted-foreground">
                          {draft.contact.email} · {draft.contact.website}
                        </div>
                      </div>
                      <div className="text-sm">
                        {draft.date}
                        <p className="font-medium">
                          <CompanyLink jobId={id} name={draft.company} /> · {draft.title}
                        </p>
                      </div>
                      {marking ? (
                        <div
                          data-letter-body
                          className="whitespace-pre-wrap text-base leading-relaxed"
                        >
                          {text}
                        </div>
                      ) : mode === 'edit' ? (
                        <Textarea
                          ref={field}
                          rows={25}
                          aria-label={m.job__letter()}
                          maxLength={12000}
                          value={text}
                          onChange={(e) => {
                            write(e.target.value)
                            done(false)
                            fail('')
                          }}
                        />
                      ) : (
                        <Citations rows={rows} text={text} active={active} pick={chooseRow} />
                      )}
                    </div>
                  )}
                  <p className="px-6 pb-5 text-xs text-muted-foreground xl:px-10">
                    {m.job__profile({ region: draft.region, date: draft.checked })}
                  </p>
                </>
              )}
            </div>
          </DocumentPane>
        ),
      )}
    </Comparison>
  )
}

function Citations({
  rows,
  text,
  active,
  pick,
}: {
  rows: Finding[]
  text: string
  active: number
  pick: (n: number) => void
}) {
  const refs = rows.flatMap((row) => {
    const selected = (row.citations ?? [])
      .filter((c) => c.offset >= 0)
      .map((c) => ({ quote: c.quote, start: c.offset, end: c.offset + c.quote.length }))
    return [...selected, ...row.refs.filter((ref) => !selected.some((c) => c.end === ref.end))].map(
      (r) => ({ ...r, row }),
    )
  })
  const stops = Array.from(
    new Set([0, text.length, ...refs.flatMap((r) => [r.start, r.end])]),
  ).sort((a, b) => a - b)
  return (
    <div className="whitespace-pre-wrap text-base leading-relaxed">
      {stops.slice(1).map((end, i) => {
        const start = stops[i]
        const mark = refs.some((r) => r.row.number === active && r.start <= start && r.end >= end)
        return (
          <Fragment key={end}>
            <span className={mark ? 'bg-accent text-accent-foreground' : undefined}>
              {text.slice(start, end)}
            </span>
            {refs
              .filter((r) => r.end === end)
              .map(({ row }) => (
                <button
                  type="button"
                  className="mx-1 cursor-pointer align-super text-xs font-semibold text-primary underline"
                  title={row.quote}
                  aria-label={m.job__reviewDetails({ number: row.number })}
                  key={row.number + ':' + end}
                  onClick={() => pick(row.number)}
                >
                  {m.job__refnum({ number: row.number })}
                </button>
              ))}
          </Fragment>
        )
      })}
    </div>
  )
}
