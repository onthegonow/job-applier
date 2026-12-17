import { DataTable } from '@/components/DataTable'
import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { desktop } from '@/lib/desktop'
import coverage from '@/lib/coverage.js'
import { asI18n, m } from '@/i18n/messages'

type Group = 'core' | 'preferred'
type Level = 'covered' | 'partial' | 'missing'
export type Requirement = {
  text: string
  quote: string
  number: number
  group: Group
  nodes: Text[]
}
export type Finding = Requirement & {
  reason: string
  status: Level
  refs: { quote: string; start: number; end: number }[]
}
export function useRequirements(jobId: string) {
  const archive = useQuery({
    queryKey: ['archive', jobId],
    enabled: !!jobId,
    queryFn: () => desktop.post('/editor/getJobArchive', { id: jobId }),
  })
  const sheet = useQuery({
    queryKey: ['requirements', jobId],
    enabled: !!jobId,
    retry: false,
    gcTime: 0,
    queryFn: () => desktop.get('/job-applier/requirements/:jobId', { jobId }),
  })
  const fromSheet = sheet.data?.status === 'ready'
  const items = useMemo<Requirement[]>(() => {
    if (!archive.data) return []
    const article = new DOMParser()
      .parseFromString(archive.data.html, 'text/html')
      .querySelector('article')
    if (!article) return []
    const lines = coverage.collect(article)
    if (sheet.data?.status === 'ready')
      return Array.from(new Map(sheet.data.requirements.map((row) => [row.id, row])).values()).map(
        (row, i) => ({
          text: row.text,
          quote: row.quote,
          number: i + 1,
          group: row.importance === 'preferred' ? 'preferred' : 'core',
          nodes: [],
        }),
      )
    return coverage.extract(lines).map((item) => ({ ...item, quote: item.text }))
  }, [archive.data, sheet.data])
  return { archive, items, fromSheet, loading: sheet.isPending || archive.isPending }
}

export function evaluate(items: Requirement[], text: string): Finding[] {
  return coverage.analyze(items, text)
}
export function CoveragePanel({
  rows,
  review,
  toggle,
  fromSheet,
  controls,
  title,
  onSelect,
  children,
}: {
  rows: Finding[]
  review: boolean
  controls: React.ReactNode
  onSelect?: (number: number) => void
  children?: React.ReactNode
  title?: string
  toggle: () => void
  fromSheet: boolean
}) {
  const core = rows.filter((r) => r.group === 'core'),
    optional = rows.filter((r) => r.group === 'preferred')
  const count = (arr: Finding[], level: Level = 'covered') =>
    arr.filter((r) => r.status === level).length
  return (
    <div className="min-w-0 shrink-0 space-y-2 rounded-lg border bg-background px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="me-auto space-y-1">
          <h3 className="text-sm font-semibold">
            {title && <span className="me-2 text-muted-foreground">{asI18n(title)}</span>}
            {core.length
              ? m.job__coreCounts({ matched: count(core), total: core.length })
              : m.job__unscored()}
          </h3>
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>{fromSheet ? m.job__sourced() : m.job__fallback()}</span>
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
          <Button size="sm" variant="outline" aria-expanded={review} onClick={toggle}>
            {review ? m.job__hide() : m.job__review()}
          </Button>
        )}
      </div>
      {review && (
        <div className="max-h-60 overflow-auto text-sm">
          {onSelect && <p className="mb-2 text-xs text-muted-foreground">{m.job__how()}</p>}
          <Review rows={rows} onSelect={onSelect} />
        </div>
      )}
      {children}
    </div>
  )
}
function Review({ rows, onSelect }: { rows: Finding[]; onSelect?: (n: number) => void }) {
  return (
    <DataTable
      rows={rows}
      label={m.job__matrix()}
      columns={[
        {
          accessorKey: 'number',
          header: m.job__item(),
          cell: ({ row: { original: r } }) =>
            onSelect ? (
              <Button
                size="sm"
                variant="secondary"
                aria-label={m.job__reviewDetails({ number: r.number })}
                onClick={() => onSelect(r.number)}
              >
                {m.job__rownum({ number: r.number })}
              </Button>
            ) : (
              r.number
            ),
        },
        {
          id: 'requirement',
          header: m.job__requirement(),
          accessorFn: (r) =>
            [r.text, r.quote, r.reason, ...r.refs.map((ref) => ref.quote)].join(' '),
          cell: ({ row: { original: r } }) => (
            <div className="min-w-40 space-y-1">
              <p>{r.text}</p>
              {r.text !== r.quote && (
                <blockquote className="text-xs text-muted-foreground">{r.quote}</blockquote>
              )}
              {r.refs.map((ref) => (
                <p key={ref.start} className="text-xs text-muted-foreground">
                  {ref.quote}
                </p>
              ))}
              <p className="text-xs text-muted-foreground">{r.reason}</p>
            </div>
          ),
        },
        { id: 'status', header: m.job__level(), accessorFn: (r) => m[`job__${r.status}`]() },
      ]}
    />
  )
}

type DocumentKind = 'us' | 'eu' | 'us-main' | 'eu-main' | 'letter'
export function useAssessment(
  jobId: string,
  document: DocumentKind,
  text: string,
  items: Requirement[],
  busy: boolean,
) {
  const client = useQueryClient()
  const key = ['assessment', jobId, document]
  const query = useQuery({
    queryKey: key,
    enabled: !!jobId,
    retry: false,
    queryFn: () => desktop.post('/editor/assessment/read', { jobId, document }),
    refetchInterval: (state) => (state.state.data?.review?.pending ? 4000 : false),
  })
  const criteria = items.map(({ text, quote, group }) => ({ text, quote, group }))
  const request = useMutation({
    mutationFn: () =>
      desktop.post('/editor/assessment/request', { jobId, document, text, criteria }),
    onSuccess: (result) => client.setQueryData(key, result),
  })
  const review = query.data?.review
  // Keep the initial estimate fixed through autosaves. An explicit request creates
  // a new, revision-bound model review. Old offsets are never used on changed text.
  const [initial, remember] = useState('')
  if (!initial && text) remember(text)
  const sameCriteria =
    review &&
    review.criteria.length === items.length &&
    review.criteria.every(
      (c, i) =>
        c.quote === items[i]?.quote && c.text === items[i]?.text && c.group === items[i]?.group,
    )
  const model = !!review && !review.pending && sameCriteria
  const previous = model ? review.text : initial
  const stale = review ? review.text !== text || !sameCriteria : initial !== text
  const rows = useMemo<Finding[]>(() => {
    if (model && review)
      return items.map((item, i) => {
        const finding = review.findings[i]
        return {
          ...item,
          status: finding.status,
          reason: finding.reason,
          refs: finding.quotes
            .map((quote) => {
              const start = review.text.indexOf(quote)
              return { start, end: start + quote.length, quote }
            })
            .filter((ref) => ref.start >= 0),
        }
      })
    if (!initial) return []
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
  }, [document, initial, items, model, review])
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
          (review?.pending && !stale)
        }
        onClick={() => request.mutate()}
      >
        {m.job__recalculate()}
      </Button>
      <span role="status">
        {request.isError || query.isError
          ? m.job__recalcFailed()
          : stale
            ? m.job__lastScore()
            : review?.pending
              ? m.job__pending()
              : model
                ? m.job__llm()
                : m.job__estimate()}
      </span>
    </div>
  )
  return {
    rows: previous !== text && stale ? rows.map((r) => ({ ...r, refs: [] })) : rows,
    controls,
  }
}

export function ResumeChecklist({
  title,
  items,
  text,
  fromSheet,
  jobId,
  region,
  busy,
}: {
  items: Requirement[]
  text: string
  fromSheet: boolean
  jobId: string
  title?: string
  region: Exclude<DocumentKind, 'letter'>
  busy: boolean
}) {
  const [show, set] = useState(false)
  const { rows, controls } = useAssessment(jobId, region, text, items, busy)
  if (!rows.length) return null
  return (
    <CoveragePanel
      title={title}
      controls={controls}
      rows={rows}
      fromSheet={fromSheet}
      review={show}
      toggle={() => set(!show)}
    />
  )
}
