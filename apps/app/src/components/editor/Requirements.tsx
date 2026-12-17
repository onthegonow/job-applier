import { useDisplay, readSheet } from './SheetReview'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { desktop } from '@/lib/desktop'
import coverage from '@/lib/coverage.js'
import { m } from '@/i18n/messages'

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
export function useJob() {
  const catalog = useQuery({
    queryKey: ['opportunities'],
    queryFn: () => desktop.post('/editor/listOpportunities', {}),
  })
  const [selected, select] = useState(
    () => new URLSearchParams(location.search).get('jobId') || localStorage.getItem('letter-job'),
  )
  const jobs = catalog.data?.jobs ?? []
  const job = jobs.find((j) => j.id === selected) ?? jobs.find((j) => j.drafted) ?? jobs[0]
  const id = job?.id ?? ''
  function picker(disabled = false) {
    if (!job)
      return (
        <span className="text-sm">
          {catalog.isError
            ? m.job__failure()
            : catalog.isPending
              ? m.job__loading()
              : m.job__empty()}
        </span>
      )
    return (
      <NativeSelect
        aria-label={m.job__pick()}
        disabled={disabled}
        value={id}
        onChange={(event) => {
          const next = event.currentTarget.value
          localStorage.setItem('letter-job', next)
          select(next)
        }}
      >
        {jobs.map((j) => (
          <option key={j.id} value={j.id}>
            {j.company} · {j.title}
          </option>
        ))}
      </NativeSelect>
    )
  }
  return { id, job, picker }
}

export function useRequirements(jobId: string) {
  const archive = useQuery({
    queryKey: ['archive', jobId],
    enabled: !!jobId,
    queryFn: () => desktop.post('/editor/getJobArchive', { id: jobId }),
  })
  const display = useDisplay(jobId)
  const live = useQuery({
    queryKey: ['requirements', jobId],
    enabled: !!jobId,
    retry: false,
    gcTime: 0,
    queryFn: () => readSheet(jobId),
  })
  const sheet = {
    data: live.data?.status === 'ready' ? live.data : display,
    isPending: live.isPending,
  }
  const fromSheet = sheet.data?.status === 'ready'
  const items = useMemo<Requirement[]>(() => {
    if (!archive.data) return []
    const article = new DOMParser()
      .parseFromString(archive.data.html, 'text/html')
      .querySelector('article')
    if (!article) return []
    const lines = coverage.collect(article)
    if (sheet.data?.status === 'ready')
      return sheet.data.requirements.map((row, i) => ({
        text: row.text,
        quote: row.quote,
        number: i + 1,
        group: row.importance === 'preferred' ? 'preferred' : 'core',
        nodes: [],
      }))
    return coverage.extract(lines).map((item) => ({ ...item, quote: item.text }))
  }, [archive.data, sheet.data])
  return { archive, items, fromSheet, loading: sheet.isPending || archive.isPending }
}

export function evaluate(items: Requirement[], text: string): Finding[] {
  return coverage.analyze(items, text)
}
export function Summary({
  rows,
  review,
  toggle,
  fromSheet,
}: {
  rows: Finding[]
  review: boolean
  toggle: () => void
  fromSheet: boolean
}) {
  const core = rows.filter((r) => r.group === 'core'),
    optional = rows.filter((r) => r.group === 'preferred')
  const count = (arr: Finding[], level: Level = 'covered') =>
    arr.filter((r) => r.status === level).length
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">
          {core.length
            ? m.job__score({ matched: count(core), total: core.length })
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
      {!!rows.length && (
        <Button size="sm" variant="outline" aria-expanded={review} onClick={toggle}>
          {review ? m.job__hide() : m.job__review()}
        </Button>
      )}
    </div>
  )
}
export function Review({ rows, onSelect }: { rows: Finding[]; onSelect?: (n: number) => void }) {
  return (
    <div className="max-h-80 divide-y overflow-auto text-sm">
      {rows.map((row) => (
        <div key={row.number} className="flex items-start gap-2 py-2">
          {onSelect ? (
            <Button
              size="sm"
              variant="secondary"
              aria-label={m.job__reviewDetails({ number: row.number })}
              onClick={() => onSelect(row.number)}
            >
              {m.job__rownum({ number: row.number })}
            </Button>
          ) : (
            <span>{row.number}</span>
          )}
          <div className="grow">
            <p>{row.text}</p>
            {row.quote !== row.text && (
              <blockquote className="text-xs text-muted-foreground">{row.quote}</blockquote>
            )}
            {row.refs.map((r) => (
              <p className="mt-1 text-xs text-muted-foreground" key={r.start}>
                {r.quote}
              </p>
            ))}
          </div>
          <span className="text-xs">{m[`job__${row.status}`]()}</span>
        </div>
      ))}
    </div>
  )
}
export function ResumeChecklist({
  items,
  text,
  fromSheet,
}: {
  items: Requirement[]
  text: string
  fromSheet: boolean
}) {
  const [show, set] = useState(false)
  const rows = useMemo(
    () =>
      evaluate(
        items,
        text
          .split('\n')
          .map((line) =>
            /^\s*(led|built|managed|created|coached|delivered|sold|launched|grew|took|defined|mentored|trained|shipped|designed|developed|implemented|reduced|owned|drove|increased)\b/i.test(
              line,
            )
              ? 'I ' + line
              : line,
          )
          .join('\n'),
      ).map((row) => ({
        ...row,
        refs: row.refs.map((ref) => ({
          ...ref,
          quote: text.includes(ref.quote) ? ref.quote : ref.quote.replace(/^I /, ''),
        })),
      })),
    [items, text],
  )
  if (!rows.length) return null
  return (
    <div className="mb-2 rounded-lg border bg-background p-3">
      <Summary rows={rows} fromSheet={fromSheet} review={show} toggle={() => set(!show)} />
      {show && <Review rows={rows} />}
    </div>
  )
}
