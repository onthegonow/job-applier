import { usePendingEdit } from '@/lib/desktop'
import {
  inProgress,
  statusChoices,
} from '../../../../packages/functions/src/job-applier/application-status'
import { ListingLink } from '@/components/ListingLink'
import { CompanyLink } from '@/components/CompanySheet'
import { useState, useMemo, useRef, useEffect, useEffectEvent } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import type { CellContext, ColumnDef } from '@tanstack/react-table'
import { Archive, ArchiveRestore, Share2, RefreshCw, Star } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@project/blocks/ui/tabs'
import { RoleStats } from './RoleStats'
import { JobBoards } from './JobBoards'
import { Emails } from './Emails'
import { HealthOutreach } from './HealthOutreach'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { Textarea } from '@project/blocks/ui/textarea'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'
import { usePaneChoice } from '@/lib/pane'
import { DataTable } from '@/components/DataTable'
import { AssistantNotice } from '@/components/AssistantNotice'
import { FirstRun } from '@/components/settings/SetupFlow'
import { SearchStrip } from '@/components/SearchStrip'
import { GetStarted } from '@/components/SetupNotice'
import { CopyButton } from '@/components/editor/BrowserRequest'
import {
  isSubmitted as applied,
  useTracker,
  useChange,
  useArchiveJobs,
  jobName,
  type Job,
} from '@/lib/tracker'
import { useProspects } from '@/lib/health'
import { asI18n, m } from '@/i18n/messages'
import { cn } from '@project/blocks/lib/utils'
const started = (job: Job) =>
  applied(job) ||
  job.done > 0 ||
  job.pages > 0 ||
  job.requests.length > 0 ||
  !!job.message ||
  inProgress(job.status)
const statusLabels: Record<string, typeof m.flow__new> = {
  New: m.flow__new,
  'In review': m.flow__inReview,
  'In Review': m.flow__inReview,
  Preparing: m.flow__inReview,
  Applied: m.flow__applied,
  'Interview Requested': m.flow__interviewRequested,
  'Interview Scheduled': m.flow__interviewScheduled,
  'Interview Complete': m.flow__interviewComplete,
  Interviewing: m.flow__interview,
  Offer: m.flow__offer,
  Negotiating: m.flow__negotiating,
  Rejected: m.flow__rejected,
  Closed: m.flow__closed,
}
// A status this list does not know came from an imported sheet, so it is shown as stored.
const statusLabel = (status: string) => statusLabels[status]?.() ?? asI18n(status)
const groupingOptions = ['progress', 'company', 'status', 'location', 'source', 'none'] as const
function Priority({ job }: { job: Job }) {
  const edit = useChange()
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="-my-1.5"
        aria-label={m.flow__priority({ title: jobName(job) })}
        aria-pressed={job.selected}
        disabled={edit.isPending}
        onClick={() =>
          edit.mutate({ jobId: job.id, version: job.version, patch: { selected: !job.selected } })
        }
      >
        <Star
          className={cn(
            'size-5',
            job.selected ? 'fill-priority text-chart-3' : 'text-muted-foreground',
          )}
        />
      </Button>
      {edit.isError && <span role="alert">{m.flow__error()}</span>}
    </>
  )
}
function Status({ job }: { job: Job }) {
  const edit = useChange()
  const { value, choices } = statusChoices(job.status, applied(job))
  return (
    <>
      <NativeSelect
        size="sm"
        aria-label={m.flow__status() + ' ' + jobName(job)}
        value={value}
        disabled={edit.isPending}
        onChange={(event) => {
          const status = event.target.value
          edit.mutate({ jobId: job.id, version: job.version, patch: { status } })
        }}
      >
        {choices.map((c) => (
          <NativeSelectOption key={c} value={c}>
            {statusLabel(c)}
          </NativeSelectOption>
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
// Keep the cell component stable when the tracker refreshes during typing.
function NotesCell({ row: { original: job } }: CellContext<Job, unknown>) {
  const edit = useChange()
  const [draft, setDraft] = useState<string>()
  const latest = useRef<string | undefined>(undefined)
  const saving = useRef(false)
  usePendingEdit(draft !== undefined && (draft !== job.notes || edit.isPending))

  async function save() {
    if (saving.current || latest.current === undefined) return
    saving.current = true
    try {
      // Edits made during a request must use the version returned by that request.
      let current = job
      while (latest.current !== current.notes) {
        const notes = latest.current
        current = await edit.mutateAsync({
          jobId: job.id,
          version: current.version,
          patch: { notes },
        })
      }
      latest.current = undefined
      setDraft(undefined)
    } catch {
      // Keep the draft in the cell for retry after the tracker refetches.
    } finally {
      saving.current = false
    }
  }
  const autosave = useEffectEvent(() => void save())
  useEffect(() => {
    if (draft === undefined || edit.isError) return
    const timer = setTimeout(autosave, 400)
    return () => clearTimeout(timer)
  }, [draft, edit.isError])
  return (
    <>
      <Textarea
        variant="cell"
        rows={1}
        maxLength={8000}
        aria-label={m.flow__notesFor({ title: jobName(job) })}
        placeholder={m.flow__addNote()}
        value={draft ?? job.notes}
        onChange={(e) => {
          if (edit.isError) edit.reset()
          latest.current = e.target.value
          setDraft(e.target.value)
        }}
        onBlur={() => {
          if (!edit.isError) void save()
        }}
        aria-busy={edit.isPending}
        aria-invalid={edit.isError}
      />
      {edit.isError && (
        <div role="alert" className="text-sm text-destructive">
          {m.flow__noteFailed()}
          <Button size="sm" variant="link" onClick={() => void save()}>
            {m.job__retry()}
          </Button>
        </div>
      )}
    </>
  )
}
type Group = 'all' | 'active' | 'applied' | 'finished' | 'priority' | 'archived'
function band(score: number | null) {
  if (score === null) return 'bg-muted text-muted-foreground'
  if (score >= 70) return 'bg-score-high text-score-ink'
  if (score >= 60) return 'bg-score-good text-score-ink'
  if (score >= 50) return 'bg-score-fair text-score-ink'
  return 'bg-score-low text-score-ink'
}
/** New facts about the job changed its score. It stays until the score changes again. */
function Updated({ previous }: { previous: number }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <Badge asChild variant="outline">
          <TooltipTrigger>{m.flow__scoreUpdated()}</TooltipTrigger>
        </Badge>
        <TooltipContent side="bottom" className="max-w-64">
          {m.flow__scoreUpdatedWhy({ previous })}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
export function Tracker() {
  const { data, isError, refetch, isFetching } = useTracker()
  const { tab = 'jobs' } = useSearch({ from: '/app/' })
  const clinics = useProspects().data?.prospects.length
  const navigate = useNavigate()
  const archive = useArchiveJobs()
  const [groupBy, setGroupBy] = usePaneChoice('tracker-group-by', 'progress', groupingOptions)
  const [share, showShare] = useState(false)
  const [group, pick] = useState<Group>(
    () => (sessionStorage.getItem('tracker-group') as Group) || 'all',
  )
  const [min, setMin] = useState(() => sessionStorage.getItem('tracker-min') ?? '')
  const columns = useMemo<ColumnDef<Job>[]>(() => {
    const cols: ColumnDef<Job>[] = [
      {
        id: 'selected',
        size: 110,
        minSize: 54,
        header: m.flow__prioritized(),
        accessorFn: (j) => j.selected,
        cell: ({ row }) => <Priority job={row.original} />,
      },
      {
        id: 'title',
        size: 172,
        minSize: 90,
        header: m.forms__tableJob(),
        accessorFn: (j) => j.title,
        cell: ({ row: { original: j } }) =>
          j.downloaded ? (
            <Button asChild size="cell" variant="link" className="max-w-full">
              <Link to="/app/resume" search={{ jobId: j.id }}>
                {asI18n(j.title)}
              </Link>
            </Button>
          ) : (
            <span>
              {asI18n(j.title)}
              {' · '}
              {j.downloadState === 'blocked'
                ? m.flow__downloadFailed()
                : j.downloadState
                  ? m.flow__downloading()
                  : m.flow__noDownload()}
            </span>
          ),
      },
      {
        id: 'company',
        size: 126,
        minSize: 80,
        header: m.forms__tableCompany(),
        accessorFn: (j) => j.company,
        cell: ({ row }) => <CompanyLink jobId={row.original.id} />,
      },
      {
        id: 'score',
        size: 87,
        minSize: 78,
        header: m.flow__score(),
        accessorFn: (j) => j.score,
        sortingFn: 'basic',
        cell: ({
          row: {
            original: { score, preliminary, triage },
          },
        }) => (
          <div className="flex flex-wrap items-center gap-1">
            <strong
              className={cn(
                'inline-flex min-w-14 justify-center rounded-md px-2 py-1 font-semibold tabular-nums',
                band(score),
              )}
            >
              {preliminary && '~'}
              {score ?? '—'}
            </strong>
            {triage?.previousTotal !== undefined && <Updated previous={triage.previousTotal} />}
          </div>
        ),
      },
      {
        id: 'progress',
        size: 120,
        minSize: 94,
        header: m.flow__progress(),
        getGroupingValue: (j) => (started(j) ? m.flow__active() : m.flow__notStarted()),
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
            <span className="text-xs whitespace-nowrap tabular-nums">
              {m.flow__count({ done: j.done, total: j.total })}
            </span>
          </div>
        ),
      },
      {
        id: 'status',
        size: 128,
        minSize: 112,
        header: m.flow__status(),
        accessorFn: (j) => statusLabel(j.status),
        cell: ({ row }) => <Status job={row.original} />,
      },
      {
        id: 'location',
        size: 103,
        minSize: 84,
        header: m.flow__location(),
        accessorFn: (j) => j.location,
      },
      {
        id: 'source',
        size: 159,
        minSize: 111,
        header: m.flow__source(),
        accessorFn: (j) => j.source,
        cell: ({ row: { original: j } }) => <ListingLink job={j} />,
      },
      {
        id: 'applied',
        size: 118,
        minSize: 85,
        header: m.flow__date(),
        accessorFn: (j) => j.applied,
      },
      {
        id: 'listing',
        size: 87,
        minSize: 85,
        header: m.flow__listing(),
        accessorFn: (j) => j.url,
        cell: ({ row }) => <ListingLink job={row.original} label={m.flow__listing()} />,
      },
      {
        id: 'notes',
        size: 135,
        minSize: 112,
        header: m.flow__notes(),
        accessorFn: (j) => j.notes,
        cell: NotesCell,
      },
    ]
    data?.headers.forEach((head, i) => {
      if ([0, 1, 2, 3, 7, 9, 18, 19, 24].includes(i)) return
      cols.push({
        id: 'c' + i,
        header: asI18n(head),
        accessorFn: (j) => listingValue(j, i),
        cell: ({ row: { original: j } }) => {
          const value = listingValue(j, i)
          return i === 17 ? (
            <ListingLink job={j} label={j.id} />
          ) : (
            <div className="whitespace-normal">{asI18n(value)}</div>
          )
        },
      })
    })
    return cols
  }, [data])
  if (isError && !data) return <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
  if (!data) return m.job__loading()
  const visible = data.jobs.filter((j) => !j.hiddenFromTracker)
  const groups = [
    ['all', m.flow__jobs(), visible],
    ['priority', m.flow__prioritized(), visible.filter((j) => j.selected)],
    ['active', m.flow__active(), visible.filter((j) => started(j) && j.done < j.total)],
    ['applied', m.flow__applied(), visible.filter(applied)],
    ['finished', m.flow__finished(), visible.filter((j) => j.done === j.total)],
    ['archived', m.flow__archived(), data.jobs.filter((j) => j.hiddenFromTracker)],
  ] as const
  function changeGroup(next: Group) {
    archive.reset()
    pick(next)
    sessionStorage.setItem('tracker-group', next)
  }
  const restoring = group === 'archived'
  const rows = (groups.find((g) => g[0] === group)?.[2] ?? visible).filter(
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
        <Button variant="outline" size="sm" aria-expanded={share} onClick={() => showShare(!share)}>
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
      <AssistantNotice feature="listings" />
      {share && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-background p-3 text-sm">
          {m.flow__shareHint()}
          <CopyButton label={m.flow__copy()} text={m.flow__export()} />
        </div>
      )}
      <Tabs
        value={tab}
        onValueChange={(v) => {
          void navigate({
            to: '/app',
            search:
              v === 'boards' || v === 'stats' || v === 'emails' || v === 'health' ? { tab: v } : {},
          })
        }}
      >
        <TabsList>
          <TabsTrigger value="jobs">{m.flow__jobs()}</TabsTrigger>
          <TabsTrigger value="boards">{m.flow__boards()}</TabsTrigger>
          <TabsTrigger value="stats">{m.stats__tab()}</TabsTrigger>
          <TabsTrigger value="emails">{m.mail__tab()}</TabsTrigger>
          <TabsTrigger value="health">
            {clinics ? m.health__tabCount({ count: clinics }) : m.health__tab()}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="health" className="min-w-0">
          <HealthOutreach />
        </TabsContent>
        <TabsContent value="emails" className="min-w-0">
          <Emails jobs={data.jobs} />
        </TabsContent>
        <TabsContent value="stats" className="min-w-0">
          <RoleStats jobs={data.jobs} />
        </TabsContent>
        <TabsContent value="boards">
          <JobBoards />
        </TabsContent>
        <TabsContent value="jobs" className="min-w-0">
          <FirstRun />
          {!data.jobs.length && (
            <div className="mb-3">
              <GetStarted />
            </div>
          )}
          <SearchStrip />
          <div className="rounded-xl border bg-background p-3 shadow-sm">
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <Label htmlFor="group-by">{m.flow__groupBy()}</Label>
              <NativeSelect
                id="group-by"
                value={groupBy}
                onChange={(event) => setGroupBy(event.currentTarget.value as typeof groupBy)}
              >
                <NativeSelectOption value="progress">{m.flow__groupProgress()}</NativeSelectOption>
                <NativeSelectOption value="company">{m.forms__tableCompany()}</NativeSelectOption>
                <NativeSelectOption value="status">{m.flow__status()}</NativeSelectOption>
                <NativeSelectOption value="location">{m.flow__location()}</NativeSelectOption>
                <NativeSelectOption value="source">{m.flow__source()}</NativeSelectOption>
                <NativeSelectOption value="none">{m.flow__ungrouped()}</NativeSelectOption>
              </NativeSelect>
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
              key={group}
              extraFilter={{
                active: group !== 'all',
                reset: () => changeGroup('all'),
                control: (
                  <NativeSelect
                    size="sm"
                    aria-label={m.table__filter({ name: m.flow__jobs() })}
                    value={group}
                    onChange={(event) => changeGroup(event.currentTarget.value as Group)}
                  >
                    {groups.map(([key, label]) => (
                      <NativeSelectOption key={key} value={key}>
                        {label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                ),
              }}
              adjustable
              remember="opportunities"
              fillColumn="notes"
              unpaged
              groupBy={groupBy === 'none' ? undefined : groupBy}
              firstGroup={m.flow__active()}
              priorityWithin={{ group: 'progress', column: 'selected' }}
              selection={{
                label: (j) => m.flow__select({ title: jobName(j) }),
                disabled: archive.isPending,
                actions: (selected, clear) => (
                  <>
                    <Button
                      size="sm"
                      variant={selected.length ? 'default' : 'outline'}
                      disabled={!selected.length || archive.isPending}
                      onClick={() =>
                        archive.mutate(
                          {
                            jobs: selected.map((job) => ({
                              jobId: job.id,
                              version: job.version,
                            })),
                            hidden: !restoring,
                          },
                          { onSuccess: clear },
                        )
                      }
                    >
                      {restoring ? <ArchiveRestore /> : <Archive />}
                      {restoring ? m.flow__restore() : m.flow__archive()}
                    </Button>
                    {archive.isError && (
                      <span role="alert" className="text-sm text-destructive">
                        {m.flow__archiveFailed()}
                      </span>
                    )}
                  </>
                ),
              }}
              hidden={columns.flatMap((c) => (c.id && /^c\d+$/.test(c.id) ? [c.id] : []))}
              label={m.nav__tracker()}
              rows={rows}
              columns={columns}
              getRowId={(row) => row.id}
              initialSorting={[{ id: 'score', desc: true }]}
            />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}
