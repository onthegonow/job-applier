import { postingMissing, problem } from '@/lib/preview'
import { ReviewLinks } from './ResumeChanges'
import { useCodexStatus } from './CodexStatus'
import { workProblem } from '@/lib/provider'
import { keepInView, usePaneOpen, usePaneScroll } from '@/lib/pane'
import {
  HighlightButton,
  CitationList,
  matches,
  useAttribution,
  useReview,
  evidenceFor,
  evidenceKey,
  type Evidence,
  type DocumentKind,
} from './Attribution'
import { PriorityHandle } from './PriorityHandle'
import { ExtractionNotice, extractionTitle, type ExtractionState } from './Extraction'
import { DataTable } from '@/components/DataTable'
import { Hint } from '@/components/Hint'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { ChevronDown, RefreshCw, X } from 'lucide-react'
import { useQuery, useMutation, useQueryClient, useIsMutating } from '@tanstack/react-query'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { desktop } from '@/lib/desktop'
import { asI18n, m } from '@/i18n/messages'

type Group = 'core' | 'preferred'
const priorities = ['P1', 'P2', 'P3'] as const
type Priority = (typeof priorities)[number]
/** `unchecked` until the assistant has read this document against it. */
type Level = 'covered' | 'partial' | 'missing' | 'unchecked'
export type Requirement = {
  id: string
  text: string
  quote: string
  number: number
  /** Missing in an application that was sent before requirements had one. */
  priority?: Priority
  group: Group
  nodes: Text[]
}
export type Finding = Requirement & {
  reason: string
  status: Level
  citations?: Evidence
  refs: { quote: string; start: number; end: number }[]
}
export const useArchive = (jobId: string) =>
  useQuery({
    queryKey: ['archive', jobId],
    enabled: !!jobId,
    retry: (failures, error) => !postingMissing(error) && failures < 3,
    queryFn: () => desktop.post('/editor/getJobArchive', { id: jobId }),
  })
type Extracted = Pick<Requirement, 'id' | 'text' | 'quote' | 'priority'> & { importance: string }
export const toRequirements = (rows: Extracted[]): Requirement[] =>
  rows.map(({ id, text, quote, importance, priority }, i) => ({
    ...{ id, text, quote, priority, number: i + 1, nodes: [] },
    group: importance === 'preferred' ? 'preferred' : 'core',
  }))
export function useRequirements(jobId: string) {
  const archive = useArchive(jobId)
  const sheet = useQuery({
    queryKey: ['requirements', jobId],
    enabled: !!jobId,
    retry: false,
    gcTime: 0,
    queryFn: () => desktop.get('/job-applier/requirements/:jobId', { jobId }),
  })
  const fromSheet = sheet.data?.status === 'ready'
  const items = useMemo<Requirement[]>(
    () => toRequirements(sheet.data?.requirements ?? []),
    [sheet.data],
  )
  return {
    sheet,
    archive,
    items,
    fromSheet,
    loading: sheet.isPending || archive.isPending,
  }
}

export function CoveragePanel({
  kind,
  onBegin,
  rows,
  review,
  toggle,
  fromSheet,
  extraction,
  status,
  controls,
  notes,
  title,
  onSelect,
  children,
}: {
  kind: DocumentKind
  onBegin?: () => void
  rows: Finding[]
  review: boolean
  extraction: ExtractionState
  /** How current the assessment is. */
  status?: React.ReactNode
  /** In the row of the list's own controls, or beside the counts while there is no list. */
  controls?: React.ReactNode
  notes?: React.ReactNode
  onSelect?: (number: number) => void
  children?: React.ReactNode
  title?: string
  toggle: () => void
  fromSheet: boolean
}) {
  const reviewId = useId()
  const { preview, active, select, paneKey, restore } = useAttribution()
  const scroll = usePaneScroll(paneKey + ':' + kind + ':table')
  useEffect(() => {
    if (!restore || !review) return
    const row = rows.find((item) => evidenceKey(kind, item) === restore)
    if (!row) return
    const { number, text, quote, group, refs } = row
    select({ kind, number, criterion: { text, quote, group }, refs })
  }, [restore, review, rows, kind, select])
  const target = preview ?? active
  const selected =
    target?.kind === kind ? rows.find((r) => matches(r, target.criterion)) : undefined
  const pane = useRef<HTMLDivElement>(null)
  // The evidence opens below the list and shortens it.
  useLayoutEffect(() => {
    const row = pane.current?.querySelector('tr[aria-selected="true"]')
    const list = row?.closest('[data-slot="table-container"]')
    if (row && list) keepInView(list, row)
  }, [selected?.id])
  function inspect(row: Finding) {
    if (preview && selected === row) {
      select()
      return
    }
    onBegin?.()
    const { number, text, quote, group, refs } = row
    select({ kind, number, criterion: { text, quote, group }, refs })
  }
  const label = review ? m.job__hide() : m.job__review()
  const core = rows.filter((r) => r.group === 'core'),
    optional = rows.filter((r) => r.group === 'preferred')
  const estimated = !fromSheet && !!rows.length
  const checked = rows.some((r) => r.status !== 'unchecked')
  const count = (arr: Finding[], level: Level = 'covered') =>
    arr.filter((r) => r.status === level).length
  const about = [
    fromSheet ? m.job__sourced() : m.job__fallback(),
    ...(onSelect && checked ? [m.job__how()] : []),
  ].join(' ')
  const listed = review && !!rows.length
  return (
    <div
      className={
        title ? 'relative flex min-w-0 flex-wrap items-center gap-2 self-start pe-10' : 'contents'
      }
    >
      <div className="contents">
        <div className="requirement-summary me-auto space-y-1">
          <h3 className="text-sm font-semibold" title={about}>
            {title && <span className="me-2 text-muted-foreground">{asI18n(title)}</span>}
            {!fromSheet || !core.length
              ? extractionTitle(extraction)
              : checked
                ? m.job__coreCounts({ matched: count(core), total: core.length })
                : m.req__core({ total: core.length })}
          </h3>
          <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            {!!rows.length && <span className="sr-only">{asI18n(about)}</span>}
            {!!rows.length && !checked && <span>{m.job__unchecked()}</span>}
            {!!core.length && checked && (
              <>
                <span>
                  {m.job__partial()} · {count(core, 'partial')}
                </span>
                <span>
                  {m.job__missing()} · {count(core, 'missing')}
                </span>
                {!!count(core, 'unchecked') && (
                  <span>
                    {m.job__unchecked()} · {count(core, 'unchecked')}
                  </span>
                )}
              </>
            )}
            {!!optional.length && checked && (
              <span>{m.job__extra({ matched: count(optional), total: optional.length })}</span>
            )}
            <span role="status" className="empty:hidden">
              {status}
            </span>
          </div>
        </div>
        {!listed && !!controls && (
          <div className="flex flex-wrap items-center gap-2">{controls}</div>
        )}
        {review && <ExtractionNotice state={extraction} estimated={estimated} />}
        {notes}
      </div>
      <div
        data-review-toggle={title ? 'draft' : 'shared'}
        className={title ? 'absolute end-0 top-1' : 'absolute end-2 top-3'}
      >
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          title={label}
          aria-label={title ? m.job__draftReviewLabel({ label, title }) : label}
          aria-expanded={review}
          aria-controls={review ? reviewId : undefined}
          onClick={() => {
            if (selected) select()
            toggle()
          }}
        >
          <ChevronDown aria-hidden="true" className={review ? 'rotate-180' : undefined} />
        </Button>
      </div>
      {review && (
        <div
          id={reviewId}
          ref={pane}
          className="requirement-review @container order-last flex max-h-72 min-h-0 min-w-0 basis-full text-sm"
        >
          {listed && (
            <Review
              kind={kind}
              onBegin={onBegin}
              rows={rows}
              inspect={inspect}
              selected={selected}
              scroller={scroll}
              controls={controls}
              detail={
                selected && (
                  <section
                    key={selected.number}
                    aria-label={m.cite__detail({ number: selected.number })}
                    className="max-h-36 min-w-0 shrink-0 overflow-auto border-t pe-4 @3xl:max-h-none @3xl:w-2/5 @3xl:border-s @3xl:border-t-0 @3xl:ps-3"
                  >
                    <div className="sticky top-0 flex items-center justify-between bg-background">
                      <h4 className="text-sm font-semibold">
                        {m.cite__detail({ number: selected.number })}
                      </h4>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={m.job__close()}
                        onClick={() => select()}
                      >
                        <X />
                      </Button>
                    </div>
                    <CitationList kind={kind} row={selected} entries={selected.citations ?? []} />
                    {onSelect && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-2"
                        onClick={() => onSelect(selected.number)}
                      >
                        {m.job__reviewDetails({ number: selected.number })}
                      </Button>
                    )}
                  </section>
                )
              }
            />
          )}
        </div>
      )}
      {children}
    </div>
  )
}
function Review({
  inspect,
  selected,
  rows,
  kind,
  onBegin,
  ...table
}: Pick<React.ComponentProps<typeof DataTable>, 'scroller' | 'controls' | 'detail'> & {
  kind: DocumentKind
  onBegin?: () => void
  rows: Finding[]
  inspect: (row: Finding) => void
  selected?: Finding
}) {
  const { paneKey, jobId, select, active, saved } = useAttribution()
  const client = useQueryClient()
  const linked = useContext(ReviewLinks)
  const rankKey = ['rank', jobId]
  const root = useRef<HTMLDivElement>(null)
  /** The control that gets the focus back once its change is saved. */
  const focus = useRef<{ control?: string; keyboard: boolean }>(undefined)
  const pending = useIsMutating({ mutationKey: rankKey }) > 0
  const reorder = useMutation({
    mutationKey: rankKey,
    mutationFn: async ({
      order = rows.map((r) => r.id),
      moved,
    }: {
      order?: string[]
      moved?: { id: string; priority: Priority }
    }) => {
      const source = client.getQueryData<{ sourceHash: string }>(['requirements', jobId])
      if (!source) throw Error()
      return desktop.post('/editor/requirements/rank', {
        jobId,
        sourceHash: source.sourceHash,
        previous: rows.map((r) => r.id),
        order,
        moved,
      })
    },
    onMutate: () => {
      const used = document.activeElement as HTMLElement | null
      return { control: used?.dataset?.focus, keyboard: !!used?.matches?.(':focus-visible') }
    },
    onSuccess: (result) => {
      select()
      client.setQueryData(['requirements', jobId], result)
      void client.invalidateQueries({ queryKey: ['outline', jobId] })
      void client.invalidateQueries({ queryKey: ['workflow-requirements', jobId] })
    },
    onError: () => void client.invalidateQueries({ queryKey: ['requirements', jobId] }),
    onSettled: (_result, _error, _change, before) => {
      focus.current = before
    },
  })
  // A row that moved, with controls that were disabled meanwhile, loses the focus.
  useLayoutEffect(() => {
    const wanted = focus.current
    if (!wanted?.control || pending) return
    focus.current = undefined
    if (document.activeElement !== document.body) return
    for (const element of root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])
      // Only the keyboard follows the row. With the pointer the list stays where it is.
      if (element.dataset.focus === wanted.control)
        element.focus({ preventScroll: !wanted.keyboard })
  })
  const grouped = rows.every((r) => r.priority)
  /** The server keeps the order within each group, so this lands at the nearest end of the other. */
  const regroup = ({ id }: Finding, priority: Priority, order?: string[]) =>
    reorder.mutate({ order, moved: { id, priority } })
  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DataTable
        {...table}
        unpaged
        getRowId={(row) => row.id}
        remember={paneKey + ':' + kind + ':requirements'}
        rows={rows}
        label={m.job__matrix()}
        onRowSelect={inspect}
        selectedRow={selected}
        linkedIds={linked?.kind === kind ? linked.ids : undefined}
        groupBy={grouped ? 'priority' : undefined}
        groups={grouped ? [...priorities] : undefined}
        columns={[
          {
            accessorKey: 'number',
            header: m.job__item(),
            enableHiding: false,
            cell: ({ table, row: { original: r } }) => (
              <div className="flex items-center gap-1">
                {!saved && (
                  <PriorityHandle
                    position={r.number}
                    text={r.text}
                    disabled={!!active || pending}
                    sorted={table
                      .getState()
                      .sorting.some((sort) => sort.id !== 'number' || sort.desc)}
                    focusId={r.id + ':handle'}
                    onMove={(to) => {
                      const { priority } = rows[to - 1]!
                      const order = rows.map((item) => item.id)
                      order.splice(r.number - 1, 1)
                      order.splice(to - 1, 0, r.id)
                      if (priority && priority !== r.priority) regroup(r, priority, order)
                      else reorder.mutate({ order })
                    }}
                    onGroup={(name) => {
                      const priority = priorities.find((each) => each === name)
                      const others = rows.map(({ id }) => id).filter((id) => id !== r.id)
                      if (priority) regroup(r, priority, [r.id, ...others])
                    }}
                    onStep={(by) => {
                      const next = rows[r.number - 1 + by]!
                      const order = rows.map((item) => item.id)
                      order[r.number - 1] = next.id
                      order[r.number - 1 + by] = r.id
                      if (next.priority === r.priority) return reorder.mutate({ order })
                      // At the edge of its group, one step is into the group beside it.
                      const beside = priorities[priorities.indexOf(r.priority!) + by]
                      if (beside) regroup(r, beside)
                    }}
                    count={rows.length}
                  />
                )}
                <HighlightButton kind={kind} row={r} onBegin={onBegin} />
                {m.job__rownum({ number: r.number })}
              </div>
            ),
          },
          ...(grouped
            ? [
                {
                  accessorKey: 'priority',
                  header: m.rank__priority(),
                  cell: ({ row: { original: r } }: { row: { original: Finding } }) =>
                    saved ? (
                      <Badge variant="outline">{m.rank__level({ level: r.priority! })}</Badge>
                    ) : (
                      <NativeSelect
                        size="sm"
                        data-focus={r.id + ':priority'}
                        aria-label={m.rank__priorityOf({ number: r.number })}
                        title={m.rank__priorityOf({ number: r.number })}
                        disabled={!!active || pending}
                        value={r.priority}
                        onChange={(event) => regroup(r, event.currentTarget.value as Priority)}
                      >
                        {priorities.map((each) => (
                          <NativeSelectOption key={each} value={each}>
                            {m.rank__level({ level: each })}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    ),
                },
              ]
            : []),
          {
            id: 'requirement',
            header: m.job__requirement(),
            accessorFn: (r) => [r.text, r.quote, r.reason].join(' '),
            cell: ({ row: { original: r } }) => (
              <div className="min-w-40 space-y-1">
                <Button
                  variant="ghost"
                  size="cell"
                  aria-pressed={selected === r}
                  aria-label={m.cite__inspect({ number: r.number, text: r.text })}
                  onClick={() => inspect(r)}
                >
                  {asI18n(r.text)}
                </Button>
                {r.text !== r.quote && (
                  <blockquote className="text-xs text-muted-foreground">{r.quote}</blockquote>
                )}
                {r.reason && <p className="text-xs text-muted-foreground">{r.reason}</p>}
              </div>
            ),
          },
          {
            id: 'status',
            header: m.job__level(),
            accessorFn: (r) => m[`job__${r.status}`](),
            cell: ({ row }) => (
              <span data-coverage={row.original.status}>{m[`job__${row.original.status}`]()}</span>
            ),
          },
        ]}
      />
      {reorder.isError && <p role="alert">{m.rank__error()}</p>}
      {pending && <p role="status">{m.rank__saving()}</p>}
    </div>
  )
}

type Assessed = NonNullable<NonNullable<ReturnType<typeof useReview>['data']>['review']>
/** Each requirement with what a saved assessment says about it. Its quotes are found in `text`. */
export function assessed(items: Requirement[], review: Assessed | null, text: string): Finding[] {
  return items.map((item) => {
    // A rank change must never move a finding to another qualification.
    const at = review?.pending ? -1 : (review?.criteria.findIndex((c) => matches(c, item)) ?? -1)
    const finding = review?.findings[at]
    return {
      ...item,
      status: finding?.status ?? 'unchecked',
      reason: finding?.reason ?? '',
      refs: (finding?.quotes ?? []).map((quote) => {
        const start = text.indexOf(quote)
        return { start, end: start + quote.length, quote }
      }),
    }
  })
}

export function useAssessment(
  jobId: string,
  document: DocumentKind,
  text: string,
  items: Requirement[],
  busy: boolean,
  revision?: string,
) {
  const client = useQueryClient()
  const key = ['assessment', jobId, document]
  const { saving, active, select } = useAttribution()
  const query = useReview(jobId, document)
  const criteria = items.map(({ text, quote, group }) => ({ text, quote, group }))
  const request = useMutation({
    scope: { id: 'citations-' + jobId },
    mutationFn: () =>
      desktop.post('/editor/assessment/request', { jobId, document, text, criteria }),
    onSuccess: (result) => {
      client.setQueryData(key, result)
      void client.invalidateQueries({ queryKey: ['tracker'] })
    },
  })
  // Accepted suggestions can bring an assessment of the text they lead to.
  const last = useRef(revision)
  useEffect(() => {
    if (last.current && revision !== last.current)
      void client.invalidateQueries({ queryKey: ['assessment', jobId, document] })
    last.current = revision
  }, [client, jobId, document, revision])
  const review = query.data?.review
  const { data: run } = useCodexStatus(jobId, review?.pending ? review.revision : undefined)
  // A rank change must never move a finding to another qualification.
  const indexes = useMemo(
    () => items.map((item) => review?.criteria.findIndex((c) => matches(c, item)) ?? -1),
    [review, items],
  )
  const sameCriteria =
    review && review.criteria.length === items.length && indexes.every((i) => i >= 0)
  const judged = review && !review.pending ? review : undefined
  // The model sees only the body. Compare the saved field revision so CSS
  // capitalization, separators and the private header cannot invalidate a review.
  const bodyMatches =
    !!review &&
    !!revision &&
    (review.version === revision || (review.bodyOnly && revision === review.revision))
  const previous = review && !bodyMatches ? review.text : text
  const changed = !!review && !!text && !bodyMatches && review.text !== text
  const stale = !!review && (changed || !sameCriteria)
  // Only the assistant judges a requirement, so one it has not seen is not checked yet.
  const rows = useMemo<Finding[]>(
    () =>
      assessed(items, judged ?? null, previous).map((row) => ({
        ...row,
        refs: row.refs.filter((ref) => ref.start >= 0),
      })),
    [items, judged, previous],
  )
  const attributed = useMemo(
    () =>
      rows.map((row) => ({
        ...row,
        refs: previous !== text && stale ? [] : row.refs,
        citations: evidenceFor(row, query.data?.citations ?? [], text),
      })),
    [rows, previous, text, stale, query.data?.citations],
  )
  const evidenceChanged = attributed.some((row, i) => {
    if (!review) return false
    const current = [...new Set(row.citations.filter((c) => c.offset >= 0).map((c) => c.quote))]
    return (
      JSON.stringify(current) !== JSON.stringify(review.criteria[indexes[i]]?.priorityQuotes ?? [])
    )
  })
  const label = review
    ? m.job__recalculate()
    : document === 'letter'
      ? m.req__checkLetter()
      : m.req__checkResume()
  const check = (
    <Hint text={label}>
      <Button
        size="sm"
        variant="outline"
        disabled={
          !jobId ||
          !text.trim() ||
          !items.length ||
          busy ||
          request.isPending ||
          saving ||
          (review?.pending && run?.state !== 'blocked' && !stale && !evidenceChanged)
        }
        onClick={() => {
          select()
          request.mutate()
        }}
      >
        <RefreshCw />
        <span>{label}</span>
      </Button>
    </Hint>
  )
  const status =
    request.isError || query.isError
      ? problem(request.error, m.job__recalcFailed())
      : review?.pending || active?.kind === document
        ? run?.state === 'blocked'
          ? workProblem(run.reason, run.assistant, run.resumeAt)
          : review?.pending
            ? m.req__checking()
            : null
        : changed && document !== 'letter'
          ? m.req__resumeChanged()
          : evidenceChanged
            ? m.cite__dirty()
            : stale
              ? m.job__lastScore()
              : judged
                ? m.job__llm()
                : null
  return { rows: attributed, check, status }
}

export function ResumeChecklist({
  title,
  items,
  text,
  revision,
  fromSheet,
  extraction,
  jobId,
  region,
  busy,
  posting,
}: {
  items: Requirement[]
  text: string
  revision?: string
  fromSheet: boolean
  extraction: ExtractionState
  jobId: string
  title?: string
  region: Exclude<DocumentKind, 'letter'>
  busy: boolean
  posting?: React.ReactNode
}) {
  const { paneKey } = useAttribution()
  // Open at first. After that only the person opens or closes it, whatever is selected beside it.
  const [show, set] = usePaneOpen(paneKey + ':' + region + ':panel', true)
  const { rows, check, status } = useAssessment(jobId, region, text, items, busy, revision)
  return (
    <CoveragePanel
      kind={region}
      title={title}
      status={status}
      controls={
        <>
          {check}
          {posting}
        </>
      }
      rows={rows}
      fromSheet={fromSheet}
      extraction={extraction}
      review={show}
      toggle={() => set(!show)}
    />
  )
}
