import { ListingLink } from '@/components/ListingLink'
import { CompanyLink } from '@/components/CompanySheet'
import { useState, useMemo } from 'react'
import { Link } from '@tanstack/react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { Database, Share2, RefreshCw } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@project/blocks/ui/tabs'
import { RoleStats } from './RoleStats'
import { JobBoards } from './JobBoards'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { Textarea } from '@project/blocks/ui/textarea'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { DataTable } from '@/components/DataTable'
import { CopyButton } from '@/components/editor/BrowserRequest'
import { useTracker, useChange, jobName, type Job } from '@/lib/tracker'
import { asI18n, m } from '@/i18n/messages'
import { cn } from '@project/blocks/lib/utils'
const applied = (job: Job) => !!job.applied || /^applied$/i.test(job.status)
const active = (job: Job) =>
  job.selected || job.done > 0 || job.pages > 0 || job.requests.length > 0 || !!job.message
function Priority({ job }: { job: Job }) {
  const edit = useChange()
  return (
    <>
      <Checkbox
        aria-label={m.flow__priority({ title: jobName(job) })}
        checked={job.selected}
        disabled={edit.isPending}
        onCheckedChange={(value) =>
          edit.mutate({ jobId: job.id, version: job.version, patch: { selected: value === true } })
        }
      />
      {edit.isError && <span role="alert">{m.flow__error()}</span>}
    </>
  )
}
function Status({ job }: { job: Job }) {
  const edit = useChange()
  const choices = [
    ...new Set([
      m.flow__new(),
      m.flow__inReview(),
      m.flow__applied(),
      m.flow__interview(),
      m.flow__offer(),
      m.flow__rejected(),
      m.flow__closed(),
      job.status,
    ]),
  ]
  return (
    <>
      <NativeSelect
        size="sm"
        aria-label={m.flow__status() + ' ' + jobName(job)}
        value={job.status}
        disabled={edit.isPending}
        onChange={(event) => {
          const status = event.target.value
          const date = new Date()
          const day = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 10)
          edit.mutate({
            jobId: job.id,
            version: job.version,
            patch: {
              status,
              applied:
                status === m.flow__applied()
                  ? job.applied || day
                  : status === m.flow__new()
                    ? ''
                    : job.applied,
            },
          })
        }}
      >
        {choices.map((c) => (
          <option key={c} value={c}>
            {asI18n(c)}
          </option>
        ))}
      </NativeSelect>
      {edit.isError && <span role="alert">{m.flow__error()}</span>}
    </>
  )
}
function listingValue(job: Job, column: number) {
  if (column === 12) return job.compensation ?? ''
  if (column === 15) return job.ageAtCapture ?? ''
  return job.cells[column] ?? ''
}
function Details({ job }: { job: Job }) {
  const edit = useChange()
  const [notes, set] = useState(job.notes)
  return (
    <details className="min-w-32">
      <summary className="cursor-pointer text-sm">{m.flow__details()}</summary>
      <div className="mt-2 grid w-64 gap-2 whitespace-normal text-sm">
        <ListingLink job={job} label={m.flow__listing()} />
        <Label>{m.flow__notes()}</Label>
        <Textarea
          aria-label={m.flow__notes()}
          value={notes}
          onChange={(e) => set(e.target.value)}
        />
        <Button
          size="sm"
          disabled={edit.isPending || job.notes === notes}
          onClick={() => edit.mutate({ jobId: job.id, version: job.version, patch: { notes } })}
        >
          {m.flow__save()}
        </Button>
        {edit.isError && <span role="alert">{m.flow__error()}</span>}
      </div>
    </details>
  )
}
type Group = 'all' | 'active' | 'applied' | 'finished' | 'priority'
function band(score: number | null) {
  if (score === null) return 'bg-muted text-muted-foreground'
  if (score >= 70) return 'bg-score-high text-score-ink'
  if (score >= 60) return 'bg-score-good text-score-ink'
  if (score >= 50) return 'bg-score-fair text-score-ink'
  return 'bg-score-low text-score-ink'
}
export function Tracker() {
  const { data, isError, refetch, isFetching } = useTracker()
  const [tab, setTab] = useState<string>(() => {
    const saved = sessionStorage.getItem('tracker-tab')
    return saved === 'boards' || saved === 'stats' ? saved : 'jobs'
  })
  const [share, showShare] = useState(false)
  const [group, pick] = useState<Group>(
    () => (sessionStorage.getItem('tracker-group') as Group) || 'all',
  )
  const [min, setMin] = useState(() => sessionStorage.getItem('tracker-min') ?? '')
  const columns = useMemo<ColumnDef<Job>[]>(() => {
    const cols: ColumnDef<Job>[] = [
      {
        id: 'selected',
        header: m.flow__prioritized(),
        accessorFn: (j) => j.selected,
        cell: ({ row }) => <Priority job={row.original} />,
      },
      {
        id: 'title',
        header: m.forms__tableJob(),
        accessorFn: (j) => j.title,
        cell: ({ row: { original: j } }) =>
          j.archived ? (
            <Link
              to="/app/resume"
              search={{ jobId: j.id }}
              className="block min-w-44 max-w-64 whitespace-normal font-semibold leading-5 text-primary hover:underline"
            >
              {asI18n(j.title)}
            </Link>
          ) : (
            <span>
              {asI18n(j.title)} · {m.flow__noArchive()}
            </span>
          ),
      },
      {
        id: 'company',
        header: m.forms__tableCompany(),
        accessorFn: (j) => j.company,
        cell: ({ row }) => <CompanyLink jobId={row.original.id} />,
      },
      {
        id: 'score',
        header: m.flow__score(),
        accessorFn: (j) => j.score,
        sortingFn: 'basic',
        cell: ({
          row: {
            original: { score },
          },
        }) => (
          <strong
            className={cn(
              'inline-flex min-w-14 justify-center rounded-md px-2 py-1 font-semibold tabular-nums',
              band(score),
            )}
          >
            {score ?? '—'}
          </strong>
        ),
      },
      {
        id: 'progress',
        header: m.flow__progress(),
        accessorFn: (j) => j.done + '/' + j.total,
        sortingFn: (a, b) =>
          a.original.done / a.original.total - b.original.done / b.original.total,
        cell: ({ row: { original: j } }) => (
          <div
            className="flex items-center gap-2"
            aria-label={m.flow__done({ done: j.done, total: j.total })}
          >
            <div className="flex w-20 gap-1">
              {(['resume', 'form', 'letter', 'outreach'] as const)
                .filter((s) => s !== 'letter' || j.cover === 'allowed')
                .map((s) => (
                  <span
                    key={s}
                    className={cn(
                      'h-1.5 flex-1 rounded-full bg-muted-foreground/20',
                      j.completed.includes(s) && 'bg-primary',
                    )}
                  />
                ))}
            </div>
            <span className="text-xs tabular-nums">
              {m.flow__count({ done: j.done, total: j.total })}
            </span>
          </div>
        ),
      },
      {
        id: 'status',
        header: m.flow__status(),
        accessorFn: (j) => j.status,
        cell: ({ row }) => <Status job={row.original} />,
      },
      { id: 'location', header: m.flow__location(), accessorFn: (j) => j.location },
      {
        id: 'source',
        header: m.flow__source(),
        accessorFn: (j) => j.source,
        cell: ({ row: { original: j } }) => <ListingLink job={j} />,
      },
      { id: 'applied', header: m.flow__date(), accessorFn: (j) => j.applied },
      {
        id: 'notes',
        header: m.flow__notes(),
        accessorFn: (j) => j.notes,
        cell: ({ row }) => <Details job={row.original} />,
      },
    ]
    data?.headers.forEach((head, i) => {
      if ([0, 1, 2, 3, 7, 18, 19, 24].includes(i)) return
      cols.push({
        id: 'c' + i,
        header: asI18n(head),
        accessorFn: (j) => listingValue(j, i),
        cell: ({ row: { original: j } }) => {
          const value = listingValue(j, i)
          return i === 9 || i === 17 ? (
            <ListingLink job={j} label={i === 17 ? j.id : m.flow__listing()} />
          ) : (
            <div className="max-w-72 min-w-20 whitespace-normal">{asI18n(value)}</div>
          )
        },
      })
    })
    return cols
  }, [data])
  if (isError) return <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
  if (!data) return m.job__loading()
  const groups = [
    ['all', m.flow__jobs(), data.jobs],
    ['priority', m.flow__prioritized(), data.jobs.filter((j) => j.selected)],
    ['active', m.flow__active(), data.jobs.filter((j) => active(j) && j.done < j.total)],
    ['applied', m.flow__applied(), data.jobs.filter(applied)],
    ['finished', m.flow__finished(), data.jobs.filter((j) => j.done === j.total)],
  ] as const
  const rows = (groups.find((g) => g[0] === group)?.[2] ?? data.jobs).filter(
    (j) => !min || (j.score ?? -1) >= Number(min),
  )
  return (
    <div className="mx-auto max-w-screen-2xl space-y-5 py-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="me-auto text-2xl font-semibold tracking-tight">{m.flow__title()}</h1>
        <Button variant="outline" size="sm" asChild>
          <Link to="/app/resume" search={{ jobId: 'main' }}>
            {m.job__masters()}
          </Link>
        </Button>
        <Button variant="outline" size="sm" onClick={() => showShare(!share)}>
          <Share2 />
          {m.flow__sheets()}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-label={m.run__refresh()}
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          <RefreshCw />
        </Button>
      </div>
      {share && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-background p-3 text-sm">
          {m.flow__shareHint()}
          <CopyButton label={m.flow__copy()} text={m.flow__export()} />
        </div>
      )}
      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v)
          sessionStorage.setItem('tracker-tab', v)
        }}
      >
        <TabsList>
          <TabsTrigger value="jobs">{m.flow__jobs()}</TabsTrigger>
          <TabsTrigger value="boards">{m.flow__boards()}</TabsTrigger>
          <TabsTrigger value="stats">{m.stats__tab()}</TabsTrigger>
        </TabsList>
        <TabsContent value="stats" className="min-w-0">
          <RoleStats jobs={data.jobs} />
        </TabsContent>
        <TabsContent value="boards">
          <JobBoards />
        </TabsContent>
        <TabsContent value="jobs" className="min-w-0">
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {groups.map(([key, label, items]) => (
                <Button
                  key={key}
                  variant={group === key ? 'default' : 'outline'}
                  aria-pressed={group === key}
                  onClick={() => {
                    pick(key)
                    sessionStorage.setItem('tracker-group', key)
                  }}
                >
                  {label}
                  <span className="font-semibold tabular-nums">{items.length}</span>
                </Button>
              ))}
            </div>
            <div className="rounded-xl border bg-background p-3 shadow-sm">
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <Label htmlFor="minimum-score">{m.flow__min()}</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  id="minimum-score"
                  className="w-24"
                  value={min}
                  onChange={(e) => {
                    setMin(e.target.value)
                    sessionStorage.setItem('tracker-min', e.target.value)
                  }}
                />
                <div className="ms-auto flex flex-wrap gap-2 text-xs font-medium">
                  {(
                    [
                      [70, m.flow__bandHigh()],
                      [60, m.flow__bandGood()],
                      [50, m.flow__bandFair()],
                      [0, m.flow__bandLow()],
                    ] as const
                  ).map(([threshold, name]) => (
                    <span key={threshold} className={cn('rounded-md px-2 py-1', band(threshold))}>
                      {name}
                    </span>
                  ))}
                </div>
              </div>
              <DataTable
                remember="opportunities"
                hidden={columns.flatMap((c) => (c.id && /^c\d+$/.test(c.id) ? [c.id] : []))}
                label={m.nav__tracker()}
                rows={rows}
                columns={columns}
                getRowId={(row) => row.id}
                initialSorting={[{ id: 'score', desc: true }]}
              />
            </div>
          </div>
        </TabsContent>
      </Tabs>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Database className="size-4" />
        {m.flow__localOnly()}
        {data.importedAt && (
          <span>
            {m.flow__imported({
              tabs: data.tabs.length,
              date: new Date(data.importedAt).toLocaleDateString(),
            })}
          </span>
        )}
      </div>
    </div>
  )
}
