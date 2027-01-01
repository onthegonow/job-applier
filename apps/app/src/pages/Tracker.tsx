import { inProgress } from '../../../../packages/functions/src/job-applier/application-status'
import { ListingLink } from '@/components/ListingLink'
import { CompanyFetch, CompanyLink } from '@/components/CompanySheet'
import { NotesField, opportunityColumns, StatusPicker } from '@/components/OpportunityCells'
import { useState, useMemo } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { Archive, ArrowLeft, Share2, RefreshCw, Star } from 'lucide-react'
import { TablePage, TablePanel } from '@project/blocks/ui/table'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@project/blocks/ui/tabs'
import { RoleStats } from './RoleStats'
import { JobBoards } from './JobBoards'
import { Emails } from './Emails'
import { HealthOutreach } from './HealthOutreach'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { Toaster } from '@project/blocks/ui/sonner'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { useViewChoice, useViewText } from '@/lib/views'
import { DataTable } from '@/components/DataTable'
import { band, Score, trackName } from '@/components/ScoreReasons'
import { ArchivedFor, ArchiveOne, Restore, archived } from '@/components/ArchiveJobs'
import { AssistantNotice } from '@/components/AssistantNotice'
import { FirstRun } from '@/components/settings/SetupFlow'
import { SearchStrip } from '@/components/SearchStrip'
import { GetStarted } from '@/components/SetupNotice'
import { StarReading } from '@/components/StarReading'
import { CopyButton } from '@/components/editor/BrowserRequest'
import {
  groupings,
  isSubmitted as applied,
  useTracker,
  useChange,
  jobName,
  type Job,
} from '@/lib/tracker'
import { useProspects } from '@/lib/health'
import { byTrack, useTrackTab } from '@/lib/tracks'
import { asI18n, m } from '@/i18n/messages'
import { cn } from '@project/blocks/lib/utils'
const started = (job: Job) =>
  applied(job) ||
  job.done > 0 ||
  job.pages > 0 ||
  job.requests.length > 0 ||
  !!job.message ||
  inProgress(job.status)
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
  return (
    <StatusPicker
      name={jobName(job)}
      status={job.status}
      submitted={applied(job)}
      pending={edit.isPending}
      error={edit.isError && m.flow__error()}
      onPick={(status) => edit.mutate({ jobId: job.id, version: job.version, patch: { status } })}
    />
  )
}
const ago = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const daysAgo = (at: number) =>
  ago.format(-Math.max(0, Math.floor((Date.now() - at) / 86_400_000)), 'day')
/** When the app first had the job. An older one is more likely to be gone. */
function Found({ job }: { job: Job }) {
  const at = Date.parse(job.cells[13] ?? '')
  if (Number.isNaN(at)) return null
  return (
    <p className="mt-1 text-xs text-muted-foreground">{m.flow__found({ when: daysAgo(at) })}</p>
  )
}
/** What the app saw on the posting. A job the person acted on stays in the list with this mark. */
function Gone({ job, seen }: { job: Job; seen: NonNullable<Job['gone']> }) {
  return (
    <div className="mt-1 text-xs text-muted-foreground">
      {!job.hiddenFromTracker && <Badge variant="outline">{m.flow__unavailable()}</Badge>}
      <p className="mt-1">
        {m.flow__goneSeen({ when: daysAgo(seen.checkedAt), words: seen.evidence })}
      </p>
    </div>
  )
}
function listingValue(job: Job, column: number) {
  if (column === 12) return job.compensation ?? ''
  if (column === 15) return job.ageAtCapture ?? ''
  return job.cells[column] ?? ''
}
function Notes({ job }: { job: Job }) {
  const edit = useChange()
  return (
    <NotesField
      row={job}
      name={jobName(job)}
      edit={edit}
      save={({ id, version }, notes) => edit.mutateAsync({ jobId: id, version, patch: { notes } })}
    />
  )
}
const groupNames = ['all', 'active', 'applied', 'finished', 'priority'] as const
type Group = (typeof groupNames)[number] | 'archived'
export function Tracker() {
  const { data, isError, refetch, isFetching } = useTracker()
  const { tab = 'jobs' } = useSearch({ from: '/app/' })
  const clinics = useProspects().data?.prospects.length
  const navigate = useNavigate()
  const tracks = data?.tracks ?? []
  const [track, showTrack] = useTrackTab(tracks)
  const [groupBy, setGroupBy] = useViewChoice('tracker:group-by', 'progress', groupings)
  const [share, showShare] = useState(false)
  const [liked, keep] = useViewChoice('tracker:group', 'all', groupNames)
  // Only until the tab closes: later it would look as if the jobs were gone.
  const [archive, openArchive] = useState(() => !!sessionStorage.getItem('tracker-archived'))
  const group: Group = archive ? 'archived' : liked
  const [lowest, setMin] = useViewText('tracker:minimum', '')
  const min = Number(lowest) ? lowest : ''
  const columns = useMemo<ColumnDef<Job>[]>(() => {
    const shared = opportunityColumns<Job>({
      company: (j) => j.company,
      companyCell: (j) => (
        <CompanyFetch of={{ companyId: j.companyId }} name={j.company} info={j.companyInfo}>
          <CompanyLink jobId={j.id} />
        </CompanyFetch>
      ),
      status: (j) => j.status,
      statusCell: (j) => <Status job={j} />,
      location: (j) => j.location,
      listing: (j) => j,
      applied: (j) => j.applied,
      notes: (j) => j.notes,
      notesCell: (j) => <Notes job={j} />,
    })
    const cols: ColumnDef<Job>[] = [
      {
        id: 'selected',
        size: 130,
        minSize: 54,
        header: m.flow__prioritized(),
        accessorFn: (j) => j.selected,
        cell: ({ row: { original: j } }) =>
          j.hiddenFromTracker ? (
            <Restore job={j} />
          ) : (
            <div className="flex flex-wrap">
              <Priority job={j} />
              <ArchiveOne job={j} />
            </div>
          ),
      },
      {
        id: 'title',
        size: 190,
        minSize: 90,
        header: m.forms__tableJob(),
        accessorFn: (j) => j.title,
        cell: ({ row: { original: j } }) => (
          <>
            {j.downloaded ? (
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
            )}
            {j.hiddenFromTracker
              ? j.archived && <ArchivedFor job={j} why={j.archived} />
              : !applied(j) && <Found job={j} />}
            {j.gone && !applied(j) && <Gone job={j} seen={j.gone} />}
            {j.learned && !j.hiddenFromTracker && <StarReading job={j} learned={j.learned} />}
          </>
        ),
      },
      shared.company,
      {
        id: 'score',
        size: 96,
        minSize: 78,
        header: m.flow__score(),
        accessorFn: (j) => j.score,
        // Of equal scores the newer job comes first, as in its place.
        sortingFn: ({ original: a }, { original: b }) =>
          (a.score ?? -1) - (b.score ?? -1) || (a.cells[13] ?? '').localeCompare(b.cells[13] ?? ''),
        cell: ({ row }) => <Score job={row.original} tracks={data?.tracks ?? []} />,
      },
      {
        id: 'progress',
        size: 120,
        minSize: 94,
        header: m.flow__progress(),
        getGroupingValue: (j) =>
          j.selected ? m.flow__prioritized() : started(j) ? m.flow__active() : m.flow__notStarted(),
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
      shared.status,
      shared.location,
      shared.source,
      shared.applied,
      shared.listing,
      shared.notes,
    ]
    if (data?.tracks.length)
      cols.push({
        id: 'track',
        header: m.tracks__track(),
        accessorFn: (j) => trackName(data.tracks, j.standing.track),
      })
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
  const restoring = group === 'archived'
  const tabs = byTrack(
    tracks,
    data.jobs.filter((j) => !!j.hiddenFromTracker === restoring),
  )
  const inTrack = byTrack(tracks, data.jobs).find(({ id }) => id === track)!.jobs
  const visible = inTrack.filter((j) => !j.hiddenFromTracker)
  const groups = [
    ['all', m.flow__jobs(), visible],
    ['priority', m.flow__prioritized(), visible.filter((j) => j.selected)],
    ['active', m.flow__active(), visible.filter((j) => started(j) && j.done < j.total)],
    ['applied', m.flow__applied(), visible.filter(applied)],
    ['finished', m.flow__finished(), visible.filter((j) => j.done === j.total)],
    ['archived', m.flow__archived(), inTrack.filter((j) => j.hiddenFromTracker)],
  ] as const
  function changeGroup(next: Group) {
    openArchive(next === 'archived')
    sessionStorage.setItem('tracker-archived', next === 'archived' ? 'yes' : '')
    if (next !== 'archived') keep(next)
  }
  const hidden = inTrack.length - visible.length
  const rows = (groups.find((g) => g[0] === group)?.[2] ?? visible).filter(
    // Every archived job can be found again, whatever its score.
    (j) => restoring || !min || (j.score ?? -1) >= Number(min),
  )
  const trackLink = (
    <Button asChild size="inline" variant="link">
      <Link to="/app/settings" search={{ focus: 'tracks' }}>
        {tracks.length ? m.tracks__edit() : m.tracks__add()}
      </Link>
    </Button>
  )
  return (
    <TablePage className="mx-auto max-w-screen-2xl">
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
          <TablePanel>
            <Tabs value={track} onValueChange={showTrack}>
              {tracks.length > 0 && (
                <div className="flex items-center gap-3">
                  <div className="-mb-1 min-w-0 overflow-x-auto pb-1">
                    <TabsList variant="line" aria-label={m.tracks__filter()}>
                      {tabs.map(({ id, name, jobs }) => {
                        const label = name
                          ? asI18n(name)
                          : id === 'all'
                            ? m.tracks__all()
                            : m.tracks__other()
                        const count = String(jobs.length)
                        return (
                          <TabsTrigger key={id} value={id} title={label} className="max-w-56">
                            <span className="truncate">{label}</span>
                            <span className="text-xs tabular-nums opacity-70">{asI18n(count)}</span>
                          </TabsTrigger>
                        )
                      })}
                    </TabsList>
                  </div>
                  {trackLink}
                </div>
              )}
              <TabsContent value={track} className="min-w-0">
                <DataTable
                  key={group + track}
                  controls={
                    <>
                      <div className="flex items-center gap-2">
                        <Label htmlFor="group-by">{m.flow__groupBy()}</Label>
                        <NativeSelect
                          id="group-by"
                          size="sm"
                          value={groupBy}
                          onChange={(event) =>
                            setGroupBy(event.currentTarget.value as typeof groupBy)
                          }
                        >
                          <NativeSelectOption value="progress">
                            {m.flow__groupProgress()}
                          </NativeSelectOption>
                          <NativeSelectOption value="company">
                            {m.forms__tableCompany()}
                          </NativeSelectOption>
                          <NativeSelectOption value="status">{m.flow__status()}</NativeSelectOption>
                          <NativeSelectOption value="location">
                            {m.flow__location()}
                          </NativeSelectOption>
                          <NativeSelectOption value="source">{m.flow__source()}</NativeSelectOption>
                          <NativeSelectOption value="none">
                            {m.flow__ungrouped()}
                          </NativeSelectOption>
                        </NativeSelect>
                      </div>
                      {!tracks.length && trackLink}
                      <div className="flex items-center gap-2">
                        <Label htmlFor="minimum-score">{m.flow__min()}</Label>
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          id="minimum-score"
                          className="w-20"
                          value={lowest}
                          onChange={(e) => setMin(e.target.value)}
                        />
                      </div>
                      {restoring ? (
                        <Button size="sm" variant="outline" onClick={() => changeGroup(liked)}>
                          <ArrowLeft />
                          {m.flow__backToJobs()}
                        </Button>
                      ) : (
                        hidden > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => changeGroup('archived')}
                          >
                            <Archive />
                            {m.flow__archivedCount({ count: hidden })}
                          </Button>
                        )
                      )}
                      <div className="flex gap-1 text-xs font-medium">
                        {(
                          [
                            [70, m.flow__bandHigh()],
                            [60, m.flow__bandGood()],
                            [50, m.flow__bandFair()],
                            [0, m.flow__bandLow()],
                          ] as const
                        ).map(([threshold, name]) => (
                          <span
                            key={threshold}
                            className={cn('rounded-md px-2 py-1', band(threshold))}
                          >
                            {name}
                          </span>
                        ))}
                      </div>
                    </>
                  }
                  extraFilter={{
                    active: group !== 'all' || !!min,
                    reset: () => {
                      changeGroup('all')
                      setMin('')
                    },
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
                  firstGroup={m.flow__prioritized()}
                  hidden={columns.flatMap((c) =>
                    c.id && /^(c\d+|track)$/.test(c.id) ? [c.id] : [],
                  )}
                  label={m.nav__tracker()}
                  rows={rows}
                  columns={columns}
                  getRowId={(row) => row.id}
                  initialSorting={[{ id: 'score', desc: true }]}
                />
              </TabsContent>
            </Tabs>
          </TablePanel>
        </TabsContent>
      </Tabs>
      <Toaster id={archived} position="bottom-center" closeButton />
    </TablePage>
  )
}
