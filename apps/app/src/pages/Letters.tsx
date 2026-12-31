import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogFooter,
} from '@project/blocks/ui/alert-dialog'
import { GenerateButton } from '@/components/editor/Generation'
import { LetterOutline, useLetterOutline } from '@/components/editor/LetterOutline'
import { PdfPreview } from '@/components/editor/PdfPreview'
import { LiveEditor } from '@/plate/LiveEditor'
import { useNavigate } from '@tanstack/react-router'
import { opposite } from '@/lib/comparison'
import { targetKey } from '@/lib/line-targets'
import { usePaneChoice, usePaneOpen, usePaneScroll } from '@/lib/pane'
import { AttributionProvider, useAttribution } from '@/components/editor/Attribution'
import { CompanyLink } from '@/components/CompanySheet'
import { useDocumentBusy, useJob } from '@/lib/tracker'
import {
  Comparison,
  DocumentPane,
  PostingPane,
  visibleSides,
  type ComparisonMode,
} from '@/components/editor/Comparison'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FileDown } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { m, asI18n } from '@/i18n/messages'
import { onlyPaper, useOnboarding } from '@/lib/onboarding'
import { desktop, usePendingEdit } from '@/lib/desktop'
import {
  useRequirements,
  useAssessment,
  CoveragePanel,
  type Finding,
} from '@/components/editor/Requirements'
import { useExtraction } from '@/components/editor/Extraction'

type Region = 'EU' | 'US'
const open = (id: string, region: Region) =>
  desktop.post('/editor/editCoverLetter', { action: 'open', id, region })
type Draft = Awaited<ReturnType<typeof open>>
type Override = { quote: string; status: Finding['status']; context: string }
type Mode = 'outline' | 'citation' | 'edit' | 'preview'

export function Letters() {
  const { id, job } = useJob()
  if (job?.cover !== 'allowed')
    return (
      <p role="status" className="mx-auto max-w-2xl p-8 text-muted-foreground">
        {job?.cover === 'unknown' ? m.flow__unknown() : m.flow__skip()}
      </p>
    )
  return (
    <AttributionProvider step="letter" key={id} jobId={id}>
      <Letter id={id} initial={job.region} />
    </AttributionProvider>
  )
}
function Letter({ id, initial }: { id: string; initial: string }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const { job } = useJob()
  const checked = job?.completed.includes('letter')
  const attribution = useAttribution()
  const marking = attribution.active?.kind === 'letter'
  const inspecting = attribution.preview?.kind === 'letter'
  const { paneKey } = attribution
  const [swapped, swap] = usePaneOpen(paneKey + ':swapped', false)
  const postingSide = swapped ? 'right' : 'left'
  const documentSide = opposite(postingSide)
  // A new key: what was saved before the posting opened by default was no choice of the person.
  const [layout, setLayout] = usePaneChoice<ComparisonMode>(paneKey + ':view', 'both', [
    'both',
    'left',
    'right',
  ])
  const panes = visibleSides(layout)
  const requirements = useRequirements(id)
  const { archive, items, fromSheet } = requirements
  const extraction = useExtraction(id, requirements)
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
  const only = onlyPaper(useOnboarding().data?.resume)?.toUpperCase()
  const regions = (['EU', 'US'] as const).filter(
    (each) => !only || each === only || each === (draft?.region ?? region),
  )
  const text = edit ?? draft?.text ?? ''
  const [mode, view] = useState<Mode>('edit')
  const flush = useRef<(() => void) | null>(null)
  const [conflict, setConflict] = useState<Draft>()
  const [reviewBusy, setReviewBusy] = useState(false)
  const [epoch, reset] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  const [proposalRegion, changeRegion] = useState<Region>()
  const existing = !!(draft?.edited || draft?.text.trim())
  const outline = useLetterOutline(id, proposalRegion ?? draft?.region, draft?.version, existing)
  const { locked: generating, applying, waiting, result: completed } = outline.generation
  const scroll = usePaneScroll(paneKey + ':' + mode)
  const showingPreview = !marking && !inspecting && mode === 'preview'
  const [working, setWorking] = useState(false)
  const [failure, fail] = useState('')
  const [exported, done] = useState(false)
  const [review, toggle] = usePaneOpen(paneKey + ':panel', true)
  const [selectedId, setSelectedId] = useState('')
  const focus = (number: number) => setSelectedId(items.find((r) => r.number === number)?.id ?? '')
  const [needSelection, showSelection] = useState(false)
  const download = useRef<HTMLAnchorElement>(null)
  const [manual, override] = useState<Record<string, Override>>({})
  const dirty = !!draft && text !== draft.text
  usePendingEdit(dirty || working || !!conflict)
  function changeText(next: string) {
    write(next)
    done(false)
    fail('')
  }
  function resolve(mine: boolean) {
    if (!conflict) return
    if (!mine) {
      changeText(conflict.text)
      reset((v) => v + 1)
    }
    save(conflict)
    setConflict(undefined)
  }
  useEffect(() => {
    if (!dirty || working || !draft || failure || conflict) return
    const commit = () => {
      clearTimeout(timeout)
      flush.current = null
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
        .catch(async () => {
          // A lost response can mean our write succeeded. Never retry over another edit.
          const latest = await open(id, draft.region).catch(() => undefined)
          if (latest && latest.version !== draft.version) {
            if (latest.text === text) save(latest)
            else setConflict(latest)
          } else fail(m.job__failedSave())
        })
        .finally(() => setWorking(false))
    }
    const timeout = window.setTimeout(commit, 450)
    flush.current = commit
    return () => {
      clearTimeout(timeout)
      flush.current = null
    }
  }, [dirty, working, draft, text, id, failure, conflict])
  useEffect(() => {
    if (!applying || !completed || !draft || failure || dirty || working || conflict) return
    let cancelled = false
    void open(id, completed.region)
      .then((next) => {
        if (cancelled) return
        if (next.version !== completed.appliedVersion) {
          setConflict(next)
          return
        }
        save(next)
        write(undefined)
        reset((v) => v + 1)
        override({})
        setSelectedId('')
        done(false)
        fail('')
        view('edit')
      })
      .catch(() => {
        if (!cancelled) fail(m.job__failure())
      })
    return () => {
      cancelled = true
    }
  }, [applying, completed, id, dirty, draft, working, conflict, failure])
  const disabled = working || dirty || !!conflict || reviewBusy || generating
  useDocumentBusy(disabled || !draft || !text.trim())
  useEffect(() => {
    if (checked && saved?.version) void client.invalidateQueries({ queryKey: ['tracker'] })
  }, [checked, saved?.version, client])
  const assessment = useAssessment(id, 'letter', text, items, disabled)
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
  const selected = rows.find((row) => row.id === selectedId)
  const active = selected?.number ?? 0
  function assess(status?: Finding['status']) {
    if (!selected) return
    const next = { ...manual }
    if (!status) delete next[selected.text]
    else {
      const selection = window.getSelection()
      const quote =
        status !== 'missing' &&
        selection?.anchorNode &&
        body.current?.contains(selection.anchorNode)
          ? selection.toString().trim()
          : ''
      const context = text.split('\n').find((line) => line.includes(quote))
      if (status !== 'missing' && (!quote || !context)) {
        showSelection(true)
        return
      }
      next[selected.text] = { quote, context: context ?? '', status }
    }
    override(next)
    view('citation')
  }
  const { select } = attribution
  const bringUp = useCallback(() => {
    select()
    view('edit')
  }, [select])
  function showOutline() {
    attribution.select()
    if (layout === postingSide) setLayout('both')
    view('outline')
  }
  async function exportLetter() {
    if (!draft || disabled) return
    attribution.select()
    setWorking(true)
    fail('')
    done(false)
    try {
      const result = await desktop.post('/editor/printCoverLetter', {
        action: 'export',
        id,
        version: draft.version,
      })
      const a = download.current
      if (!a) return
      a.href = 'data:application/pdf;base64,' + result.base64
      a.download = draft.contact.name.replace(/\s+/g, '-') + '-Cover-Letter.pdf'
      a.click()
      done(true)
    } catch (error) {
      fail(error instanceof Error ? error.message : m.job__failure())
    } finally {
      setWorking(false)
    }
  }
  const chooseRow = (number: number) => {
    attribution.select()
    focus(number)
    view('citation')
  }
  return (
    <>
      <AlertDialog open={needSelection} onOpenChange={showSelection}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.job__selectText()}</AlertDialogTitle>
            <AlertDialogDescription>{m.job__selectionHint()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>{m.job__close()}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div hidden>
        <Button asChild>
          <a ref={download}>{m.job__export()}</a>
        </Button>
      </div>
      <Comparison
        busy={disabled}
        showingPosting={panes.includes(postingSide)}
        togglePosting={() => setLayout(panes.includes(postingSide) ? documentSide : 'both')}
        mode={layout}
        onMode={setLayout}
        onSwap={() => swap(!swapped)}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void navigate({ to: '/app/forms', search: { jobId: id } })}
            >
              <ArrowLeft />
              {m.flow__backToForm()}
            </Button>
            <NativeSelect
              size="sm"
              value={proposalRegion ?? draft?.region ?? region}
              title={m.outline__region()}
              disabled={disabled || outline.busy}
              aria-label={m.job__region()}
              onChange={(event) => {
                const choice = event.target.value as Region
                if (draft) {
                  changeRegion(choice)
                  showOutline()
                } else choose(choice)
              }}
            >
              {!draft && !region && (
                <NativeSelectOption disabled value="">
                  {m.job__select()}
                </NativeSelectOption>
              )}
              {regions.map((value) => (
                <NativeSelectOption key={value} value={value}>
                  {value}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {draft && (
              <>
                <GenerateButton
                  state={outline.generation}
                  existing={existing}
                  disabled={
                    disabled ||
                    outline.busy ||
                    outline.scope === 'default' ||
                    !items.length ||
                    outline.query.isFetching
                  }
                  onStart={() => {
                    fail('')
                    showOutline()
                  }}
                />
                <Button
                  size="sm"
                  disabled={disabled || draft.stale || !text.trim()}
                  onClick={() => void exportLetter()}
                >
                  <FileDown />
                  {m.job__export()}
                </Button>
              </>
            )}
          </div>
        }
        coverage={(posting) => (
          <CoveragePanel
            kind="letter"
            onBegin={() => {
              if (layout === postingSide) setLayout('both')
              focus(0)
            }}
            rows={rows}
            fromSheet={fromSheet}
            extraction={extraction}
            review={review && !selected}
            status={assessment.status}
            controls={
              <>
                {assessment.check}
                {posting}
              </>
            }
            notes={
              <>
                {waiting && mode !== 'outline' && (
                  <div
                    role="status"
                    className="order-last flex basis-full items-center gap-2 text-sm"
                  >
                    {m.outline__waiting()}
                    <Button size="sm" onClick={showOutline}>
                      {m.action__letterDraft_open()}
                    </Button>
                  </div>
                )}
                {draft?.stale && (
                  <p className="order-last basis-full text-xs text-muted-foreground" role="status">
                    {m.job__stale()}
                  </p>
                )}
                {conflict && (
                  <div
                    role="alert"
                    className="order-last flex basis-full items-center gap-2 text-sm"
                  >
                    {m.job__conflict()}
                    <Button size="sm" onClick={() => resolve(true)}>
                      {m.job__mine()}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => resolve(false)}>
                      {m.job__theirs()}
                    </Button>
                  </div>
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
            }
            onSelect={chooseRow}
            toggle={() => {
              toggle(!(review && !selected))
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
                  <Button size="sm" variant="ghost" onClick={() => focus(0)}>
                    {m.job__close()}
                  </Button>
                </div>
              </div>
            )}
          </CoveragePanel>
        )}
      >
        {panes.map((side) =>
          side === postingSide ? (
            <PostingPane key="posting" archive={archive} selectedQuote={selected?.quote} />
          ) : (
            <DocumentPane
              key="letter"
              kind="letter"
              text={text}
              toolbar={
                draft && (
                  <>
                    {(['edit', 'outline', 'citation', 'preview'] as const).map((tab) => (
                      <Button
                        key={tab}
                        variant={!marking && !inspecting && mode === tab ? 'secondary' : 'ghost'}
                        size="sm"
                        aria-pressed={!marking && !inspecting && mode === tab}
                        disabled={reviewBusy || (tab === 'preview' && (disabled || !text.trim()))}
                        onClick={() => {
                          attribution.select()
                          view(tab)
                        }}
                      >
                        {m[`job__${tab}`]()}
                      </Button>
                    ))}
                    <span className="ms-auto text-xs text-muted-foreground">
                      {m.job__count({ count: text.match(/\S+/g)?.length ?? 0 })}
                    </span>
                    <span role="status" className="ms-2 text-xs text-muted-foreground">
                      {generating
                        ? m.gen__busy()
                        : conflict || (failure && dirty)
                          ? m.job__unsaved()
                          : working || dirty || reviewBusy
                            ? m.job__saving()
                            : exported
                              ? m.job__prepared()
                              : m.job__saved()}
                    </span>
                  </>
                )
              }
            >
              <div
                ref={draft && !showingPreview ? scroll : undefined}
                data-letter-scroll
                className="absolute inset-0 overflow-auto"
              >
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
                    <div
                      ref={body}
                      hidden={mode !== 'edit' || marking || inspecting}
                      className="h-full min-h-0"
                      onBlur={() => flush.current?.()}
                    >
                      <LiveEditor
                        key={id + draft.region + epoch}
                        jobId={id}
                        region={draft.region === 'EU' ? 'eu' : 'us'}
                        kind="letter"
                        fields={{ letter: text }}
                        requirements={items}
                        changes={[]}
                        run="letter"
                        locked={generating}
                        reuseKey={targetKey(id, 'letter', draft.region === 'EU' ? 'eu' : 'us')}
                        onReuse={bringUp}
                        onBusy={setReviewBusy}
                        onEdit={(s) => {
                          if (s.fields.letter !== text) changeText(s.fields.letter)
                        }}
                      />
                    </div>
                    {mode === 'edit' && !marking && !inspecting ? null : mode === 'outline' &&
                      !marking &&
                      !inspecting ? (
                      <LetterOutline state={outline} version={draft.version} />
                    ) : showingPreview ? (
                      <PdfPreview
                        title={m.job__preview()}
                        id={'letter:' + id}
                        version={dirty || working ? undefined : draft.version}
                        print={() =>
                          desktop.post('/editor/printCoverLetter', {
                            action: 'preview',
                            id,
                            version: draft.version,
                          })
                        }
                      />
                    ) : (
                      <div className="space-y-5 p-6 xl:p-10">
                        {(mode !== 'edit' || marking || inspecting) && (
                          <>
                            <div className="border-b pb-3">
                              <h3 className="text-xl font-semibold">{draft.contact.name}</h3>
                              <div className="text-sm text-muted-foreground">
                                {[draft.contact.email, draft.contact.phone, draft.contact.website]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            </div>
                            <div className="text-sm">
                              {draft.date}
                              <p className="font-medium">
                                <CompanyLink jobId={id} name={draft.company} /> · {draft.title}
                              </p>
                            </div>
                          </>
                        )}
                        {marking || inspecting ? (
                          <div
                            data-letter-body
                            className="whitespace-pre-wrap text-base leading-relaxed"
                          >
                            {text}
                          </div>
                        ) : (
                          <Citations rows={rows} text={text} active={active} pick={chooseRow} />
                        )}
                      </div>
                    )}
                    {mode !== 'edit' && (
                      <p className="px-6 pb-5 text-xs text-muted-foreground xl:px-10">
                        {draft.checked
                          ? m.job__profile({ region: draft.region, date: draft.checked })
                          : m.job__profileOwn({ region: draft.region })}
                      </p>
                    )}
                  </>
                )}
              </div>
            </DocumentPane>
          ),
        )}
      </Comparison>
    </>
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
                <Button
                  variant="link"
                  size="inline"
                  type="button"
                  className="mx-1 align-super"
                  title={asI18n(row.quote)}
                  aria-label={m.job__reviewDetails({ number: row.number })}
                  key={row.number + ':' + end}
                  onClick={() => pick(row.number)}
                >
                  {m.job__refnum({ number: row.number })}
                </Button>
              ))}
          </Fragment>
        )
      })}
    </div>
  )
}
