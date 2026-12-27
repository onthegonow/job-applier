import { postingMissing, problem } from '@/lib/preview'
import { ReviewLinks } from './ResumeChanges'
import { useCodexStatus } from './CodexStatus'
import { workProblem } from '@/lib/provider'
import { usePaneOpen, usePaneScroll } from '@/lib/pane'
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
import { DataTable } from '@/components/DataTable'
import { useContext, useEffect, useId, useMemo, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { useQuery, useMutation, useQueryClient, useIsMutating } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { desktop } from '@/lib/desktop'
import coverage from '@/lib/coverage.js'
import { asI18n, m } from '@/i18n/messages'

type Group = 'core' | 'preferred'
type Level = 'covered' | 'partial' | 'missing'
export type Requirement = {
  id: string
  text: string
  quote: string
  number: number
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
    () =>
      (sheet.data?.requirements ?? []).map((row, i) => ({
        id: row.id,
        text: row.text,
        quote: row.quote,
        number: i + 1,
        group: row.importance === 'preferred' ? 'preferred' : 'core',
        nodes: [],
      })),
    [sheet.data],
  )
  return {
    archive,
    items,
    fromSheet,
    error: sheet.isError,
    loading: sheet.isPending || archive.isPending,
  }
}

export function evaluate(items: Requirement[], text: string): Finding[] {
  return coverage.analyze(items, text)
}
export function CoveragePanel({
  kind,
  onBegin,
  rows,
  review,
  toggle,
  fromSheet,
  controls,
  title,
  onSelect,
  children,
}: {
  kind: DocumentKind
  onBegin?: () => void
  rows: Finding[]
  review: boolean
  controls: React.ReactNode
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
  const count = (arr: Finding[], level: Level = 'covered') =>
    arr.filter((r) => r.status === level).length
  return (
    <div
      className={
        title ? 'relative flex min-w-0 flex-wrap items-center gap-2 self-start pe-10' : 'contents'
      }
    >
      <div className="requirement-summary me-auto space-y-1">
        <h3
          className="text-sm font-semibold"
          title={fromSheet ? m.job__sourced() : m.job__fallback()}
        >
          {title && <span className="me-2 text-muted-foreground">{asI18n(title)}</span>}
          {core.length
            ? m.job__coreCounts({ matched: count(core), total: core.length })
            : m.job__unscored()}
        </h3>
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          <span className="sr-only">{fromSheet ? m.job__sourced() : m.job__fallback()}</span>
          {!!core.length && (
            <>
              <span>
                {m.job__partial()} · {count(core, 'partial')}
              </span>
              <span>
                {m.job__missing()} · {count(core, 'missing')}
              </span>
            </>
          )}
          {!!optional.length && (
            <span>{m.job__extra({ matched: count(optional), total: optional.length })}</span>
          )}
        </div>
      </div>
      {controls}
      {!!rows.length && (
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
      )}
      {!!rows.length && review && (
        <div
          id={reviewId}
          className="requirement-review @container order-last flex min-h-0 min-w-0 basis-full max-h-60 text-sm"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-2 @3xl:flex-row">
            <div ref={scroll} className="min-h-0 min-w-0 flex-1 overflow-auto pe-4">
              {onSelect && <p className="mb-2 text-xs text-muted-foreground">{m.job__how()}</p>}
              <Review
                kind={kind}
                onBegin={onBegin}
                rows={rows}
                inspect={inspect}
                selected={selected}
              />
            </div>
            {selected && (
              <section
                key={selected.number}
                aria-label={m.cite__detail({ number: selected.number })}
                className="max-h-36 min-w-0 overflow-auto border-t pe-4 @3xl:max-h-none @3xl:w-2/5 @3xl:border-s @3xl:border-t-0 @3xl:ps-3"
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
            )}
          </div>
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
}: {
  kind: DocumentKind
  onBegin?: () => void
  rows: Finding[]
  inspect: (row: Finding) => void
  selected?: Finding
}) {
  const { paneKey, jobId, select, active } = useAttribution()
  const client = useQueryClient()
  const linked = useContext(ReviewLinks)
  const rankKey = ['rank', jobId]
  const pending = useIsMutating({ mutationKey: rankKey }) > 0
  const reorder = useMutation({
    mutationKey: rankKey,
    mutationFn: async (order: string[]) => {
      const source = client.getQueryData<{ sourceHash: string }>(['requirements', jobId])
      if (!source) throw Error()
      return desktop.post('/editor/requirements/rank', {
        jobId,
        sourceHash: source.sourceHash,
        previous: rows.map((r) => r.id),
        order,
      })
    },
    onSuccess: (result) => {
      select()
      client.setQueryData(['requirements', jobId], result)
      void client.invalidateQueries({ queryKey: ['outline', jobId] })
      void client.invalidateQueries({ queryKey: ['workflow-requirements', jobId] })
    },
    onError: () => void client.invalidateQueries({ queryKey: ['requirements', jobId] }),
  })
  return (
    <>
      {reorder.isError && <p role="alert">{m.rank__error()}</p>}
      {pending && <p role="status">{m.rank__saving()}</p>}
      <DataTable
        unpaged
        getRowId={(row) => row.id}
        remember={paneKey + ':' + kind + ':requirements'}
        rows={rows}
        label={m.job__matrix()}
        onRowSelect={inspect}
        selectedRow={selected}
        linkedIds={linked?.kind === kind ? linked.ids : undefined}
        columns={[
          {
            accessorKey: 'number',
            header: m.job__item(),
            enableHiding: false,
            cell: ({ table, row: { original: r } }) => (
              <div className="flex items-center gap-1">
                <PriorityHandle
                  position={r.number}
                  text={r.text}
                  disabled={!!active || pending}
                  sorted={table
                    .getState()
                    .sorting.some((sort) => sort.id !== 'number' || sort.desc)}
                  onMove={(to) => {
                    const ids = rows.map((item) => item.id)
                    const [moved] = ids.splice(r.number - 1, 1)
                    ids.splice(to - 1, 0, moved)
                    reorder.mutate(ids)
                  }}
                  count={rows.length}
                />
                <HighlightButton kind={kind} row={r} onBegin={onBegin} />
                {m.job__rownum({ number: r.number })}
              </div>
            ),
          },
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
                <p className="text-xs text-muted-foreground">{r.reason}</p>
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
    </>
  )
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
  const review = query.data?.review
  const { data: run } = useCodexStatus(jobId, review?.pending ? review.revision : undefined)
  // Keep the initial estimate fixed through autosaves. An explicit request creates
  // a new, revision-bound model review. Old offsets are never used on changed text.
  const [initial, remember] = useState('')
  if (!initial && text) remember(text)
  // A rank change must never move a finding to another qualification.
  const indexes = useMemo(
    () => items.map((item) => review?.criteria.findIndex((c) => matches(c, item)) ?? -1),
    [review, items],
  )
  const sameCriteria =
    review && review.criteria.length === items.length && indexes.every((i) => i >= 0)
  const model = !!review && !review.pending && sameCriteria
  // The model sees only the body. Compare the saved field revision so CSS
  // capitalization, separators and the private header cannot invalidate a review.
  const bodyMatches = review?.bodyOnly && revision === review.revision
  const previous = model ? (bodyMatches ? text : review.text) : initial
  const stale = review ? (!bodyMatches && review.text !== text) || !sameCriteria : initial !== text
  const rows = useMemo<Finding[]>(() => {
    if (model && review)
      return items.map((item, i) => {
        const finding = review.findings[indexes[i]]
        return {
          ...item,
          status: finding.status,
          reason: finding.reason,
          refs: finding.quotes
            .map((quote) => {
              const start = previous.indexOf(quote)
              return { start, end: start + quote.length, quote }
            })
            .filter((ref) => ref.start >= 0),
        }
      })
    if (!initial)
      return items.map((item) => ({ ...item, status: 'missing' as const, reason: '', refs: [] }))
    const narrative =
      document === 'letter'
        ? initial
        : initial
            .split('\n')
            .map((line) =>
              /^\s*(led|built|managed|created|coached|delivered|sold|launched|grew|took|defined|mentored|trained|shipped|designed|developed|implemented|reduced|owned|drove|increased)\b/i.test(
                line,
              )
                ? 'I ' + line
                : line,
            )
            .join('\n')
    return evaluate(items, narrative).map((row) => ({
      ...row,
      refs: row.refs.map((ref) => ({
        ...ref,
        quote: initial.includes(ref.quote) ? ref.quote : ref.quote.replace(/^I /, ''),
      })),
    }))
  }, [document, initial, items, model, review, indexes, previous])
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
    const current = [...new Set(row.citations.filter((c) => c.offset >= 0).map((c) => c.quote))]
    return (
      JSON.stringify(current) !== JSON.stringify(review?.criteria[indexes[i]]?.priorityQuotes ?? [])
    )
  })
  const controls = (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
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
          query.isPending ||
          (review?.pending && run?.state !== 'blocked' && !stale && !evidenceChanged)
        }
        onClick={() => {
          select()
          request.mutate()
        }}
      >
        {m.job__recalculate()}
      </Button>
      <span role="status" className="empty:hidden">
        {request.isError || query.isError
          ? problem(request.error, m.job__recalcFailed())
          : review?.pending || active?.kind === document
            ? run?.state === 'blocked'
              ? workProblem(run.reason, run.assistant, run.resumeAt)
              : null
            : evidenceChanged
              ? m.cite__dirty()
              : stale
                ? m.job__lastScore()
                : model
                  ? m.job__llm()
                  : null}
      </span>
    </div>
  )
  return {
    rows: attributed,
    controls,
  }
}

export function ResumeChecklist({
  title,
  items,
  text,
  revision,
  fromSheet,
  jobId,
  region,
  busy,
}: {
  items: Requirement[]
  text: string
  revision?: string
  fromSheet: boolean
  jobId: string
  title?: string
  region: Exclude<DocumentKind, 'letter'>
  busy: boolean
}) {
  const { paneKey } = useAttribution()
  const linked = useContext(ReviewLinks)
  const [show, set] = usePaneOpen(paneKey + ':' + region + ':expanded', true)
  useEffect(() => {
    if (linked?.kind === region && linked.ids.length && !show) set(true)
  }, [linked, region, show, set])
  const { rows, controls } = useAssessment(jobId, region, text, items, busy, revision)
  if (!rows.length) return null
  return (
    <CoveragePanel
      kind={region}
      title={title}
      controls={controls}
      rows={rows}
      fromSheet={fromSheet}
      review={show}
      toggle={() => set(!show)}
    />
  )
}
