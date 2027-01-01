import { problem } from '@/lib/preview'
import { desktop } from '@/lib/desktop'
import { useQuery, useMutation } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ChevronDown,
  CircleAlert,
  CircleDot,
  CircleHelp,
  Clock3,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@project/blocks/ui/popover'
import { ScrollArea } from '@project/blocks/ui/scroll-area'
import { m, asI18n } from '@/i18n/messages'
import {
  activityState,
  age,
  browserProgress,
  byOpportunity,
  itemLink,
  percentDone,
  readyToSubmit,
  recent,
  updatePage,
  workflowOutcome,
} from '@/lib/activity'
import type { Job, TrackerData } from '@/lib/tracker'
import { CompanyLink } from './CompanySheet'
import { StateMark } from './Logo'
import { useAutomationRefusal } from '@/lib/provider'
import { useFollowWork } from '@/lib/fresh'
import { RemarkLine, useRemarks } from './AssistantRemarks'
import { useViewOpen } from '@/lib/views'
import { AssistantNotice } from './AssistantNotice'
import { RequestNotice } from './editor/BrowserRequest'
import { ThreadLink } from './editor/CodexStatus'
import { ReviewAndSubmit } from './editor/ReviewAndSubmit'
import { WorkRow, type WorkState } from './WorkRow'

// The tray's one feed: what waits for the person, what is working and what finished.
const readActions = () => desktop.post('/editor/actions', {})
type Feed = Awaited<ReturnType<typeof readActions>>
/** Every reader shares one request. It comes round faster while work is under way. */
export const useActions = () =>
  useQuery({
    queryKey: ['actions'],
    queryFn: readActions,
    refetchInterval: ({ state }) =>
      state.data?.working.some((work) => work.state === 'running' || work.state === 'queued')
        ? 3000
        : 10000,
  })
type Action = Feed['items'][number]
type Work = Feed['working'][number]
type Entry = {
  id: string
  job?: Job
  /** The browser request this is, when it is one. */
  request?: string
  to: Work['route']
  state: WorkState
  label: string
  note?: string
  percent?: number | null
  summary?: string
  detail?: ReactNode
}
/** One row of Needs you: an item from the server's list, or a browser action that stalled here. */
type Need = {
  key: string
  jobId: string | null
  action?: Action
  entry?: Entry
}

const variants = {
  idle: 'outline',
  working: 'working',
  arrived: 'arrived',
  needs: 'attention',
  unknown: 'outline',
} as const
const rank = { stalled: 0, running: 1, blocked: 2, unknown: 2, queued: 3, waiting: 4, last: 5 }
const pageNames = {
  '/app': m.nav__tracker,
  '/app/forms': m.nav__forms,
  '/app/outreach': m.nav__outreach,
  '/app/interviews': m.nav__interviews,
  '/app/resume': m.nav__home,
  '/app/letters': m.nav__letters,
  '/app/rules': m.rules__title,
  '/app/settings': m.provider__settings,
}
const time = (when: number) =>
  new Date(when).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function stateText({ state, until }: Pick<Work, 'state' | 'until'>) {
  if (state === 'unknown') return m.activity__unknown()
  if (state === 'blocked') return m.activity__attention()
  if (state === 'queued') return m.run__queued()
  if (state === 'running') return m.run__running()
  return until === null ? m.activity__waiting() : m.activity__until({ when: time(until) })
}

function workLabel({ kind, document }: Pick<Work, 'kind' | 'document'>) {
  if (kind === 'review' || kind === 'generation' || kind === 'outreach')
    return m[`activity__${kind}`]({
      document: document === 'letter' ? m.nav__letters() : m.nav__home(),
    })
  return m[`activity__${kind}`]()
}

/** The feed's work as rows, then the open job's last update. Nothing here asks the server. */
function entriesOf(working: Work[], jobs: Job[], current?: Job) {
  const entries: Entry[] = []
  for (const work of working) {
    const job = jobs.find((j) => j.id === work.jobId)
    const entry = {
      id: work.key,
      job,
      to: work.route,
      label: workLabel(work),
      percent: percentDone(work),
    }
    const item = job?.requests.find((r) => r.token === work.requestId)
    if (work.kind !== 'capture' && work.kind !== 'fill' && work.kind !== 'lead') {
      entries.push({
        ...entry,
        state: work.state,
        note: work.step ?? stateText(work),
        detail: work.threadId && <ThreadLink id={work.threadId} />,
      })
      continue
    }
    const run = work.request ?? undefined
    const progress = browserProgress(run)
    const field = progress.current
    const summary = progress.stalled
      ? m.activity__stalled({ seconds: run!.idleSeconds! })
      : field && run?.state === 'running'
        ? m[`codex__${field.state}`]({ number: field.number })
        : undefined
    entries.push({
      ...entry,
      request: work.requestId ?? undefined,
      state: progress.stalled ? 'stalled' : work.state,
      summary,
      note: summary ?? stateText(work),
      detail: (
        <>
          {!!progress.total && (
            <p className="text-xs text-muted-foreground">
              {m.activity__fields({
                done: progress.done,
                total: progress.total,
              })}
            </p>
          )}
          {/* A status that could not be read is not shown as any state of the request. */}
          {job && item && run ? (
            <RequestNotice job={job} item={item} status={{ data: run, isError: false }} />
          ) : (
            <p className="text-sm text-muted-foreground">{m.activity__unknownHint()}</p>
          )}
        </>
      ),
    })
  }
  // A complete form is in the Needs-you list, so it is not repeated as the last update.
  if (
    current &&
    !readyToSubmit(current) &&
    !current.requests.length &&
    (current.lastAction || current.threadId)
  )
    entries.push({
      id: 'last:' + current.id,
      job: current,
      label: m.activity__last(),
      to: '/app/forms',
      state: 'last',
      detail: (
        <>
          {current.lastAction && (
            <p className="text-sm text-muted-foreground">{asI18n(current.lastAction)}</p>
          )}
          {current.threadId && <ThreadLink id={current.threadId} />}
        </>
      ),
    })
  return entries.sort((a, b) => rank[a.state] - rank[b.state])
}

function NeedRow({ need, job }: { need: Need; job?: Job }) {
  const { action, entry } = need
  const kind = action?.kind
  const text = !kind
    ? m.action__stalled()
    : kind === 'answers' ||
        kind === 'rulesReady' ||
        kind === 'jobsFound' ||
        kind === 'clinicsFound' ||
        kind === 'resumeQuestions'
      ? m[`action__${kind}`]({ count: action.count ?? 0 })
      : m[`action__${kind}`]()
  const Icon =
    !action || action.unknown
      ? TriangleAlert
      : action.deadline !== null
        ? Clock3
        : action.urgency === 'high'
          ? CircleAlert
          : CircleDot
  const link = action
    ? itemLink(action)
    : { to: entry!.to, search: entry!.job ? { jobId: entry!.job.id } : {} }
  const since = action && age(action.firstSeen)
  return (
    <li className="space-y-2 py-2">
      <div className="flex items-start gap-2">
        <Icon
          aria-hidden
          className={
            !action || action.urgency === 'high'
              ? 'mt-0.5 size-4 shrink-0 text-attention'
              : 'mt-0.5 size-4 shrink-0 text-muted-foreground'
          }
        />
        <p className="min-w-0 flex-1">{text}</p>
        {action && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {action.deadline !== null
              ? m.action__due({ when: time(action.deadline) })
              : m[`action__${since!.unit}`]({ count: since!.count })}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 ps-6">
        <PopoverClose asChild>
          <Button size="sm" variant="outline" asChild>
            {/* Every item names its own screen, job and item. The pages check what they accept. */}
            <Link
              to={link.to}
              search={link.search as never}
              onClick={() => {
                // What a search found is news until it is opened.
                if (kind === 'jobsFound' || kind === 'clinicsFound')
                  void desktop.post('/editor/actions/seen', { key: action!.key }).catch(() => {})
              }}
            >
              {kind ? m[`action__${kind}_open`]() : m.activity__show()}
            </Link>
          </Button>
        </PopoverClose>
        {kind === 'submit' && job && <ReviewAndSubmit job={job} />}
      </div>
      {entry && <div className="ps-6">{entry.detail}</div>}
    </li>
  )
}

function EntryRow({ entry: { job, label, note, percent, to, detail, state } }: { entry: Entry }) {
  return (
    <WorkRow
      state={state}
      label={label}
      note={note}
      percent={percent}
      where={
        job && (
          <>
            <CompanyLink jobId={job.id} />
            <PopoverClose asChild>
              <Button size="inline" variant="link" asChild>
                <Link to={to} search={{ jobId: job.id }}>
                  {asI18n(job.title)}
                </Link>
              </Button>
            </PopoverClose>
          </>
        )
      }
    >
      {detail}
    </WorkRow>
  )
}

function Section({
  title,
  open: initial = false,
  view,
  children,
}: {
  title: string
  view: 'activity:working' | 'activity:done' | 'activity:remarks'
  open?: boolean
  children: ReactNode
}) {
  const [open, toggle] = useViewOpen(view, initial)
  return (
    <Collapsible open={open} onOpenChange={toggle}>
      <CollapsibleTrigger asChild>
        <Button size="sm" variant="ghost" className="group w-full justify-between">
          <span className="text-xs font-semibold tracking-wide uppercase">{asI18n(title)}</span>
          <ChevronDown className="transition-transform group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

export function ActivityTray({ data, current }: { data?: TrackerData; current?: Job }) {
  const refusal = useAutomationRefusal()
  const session = 'activity-tray'
  const actions = useActions()
  const { refetch } = actions
  const update = useMutation({
    mutationFn: (params: { check?: boolean; ack?: number }) =>
      desktop.post('/editor/events', { session, ...params }),
    onSuccess: () => refetch(),
  })
  const pause = useMutation({
    mutationFn: (paused: boolean) => desktop.post('/editor/pause/set', { paused }),
    onSuccess: () => refetch(),
  })
  // The list is computed from saved state, so it is read again whenever that state changes.
  useEffect(() => {
    void refetch()
  }, [data, refetch])

  // A long list of work is one line for each job, until the person asks for each piece.
  const [each, showEach] = useState(false)
  const feed = actions.data
  // Work that ended, an update that arrived and a new item each change what the pages show.
  useFollowWork(
    feed &&
      [
        feed.done.reduce((last, { sequence }) => Math.max(last, sequence), 0),
        ...feed.working.map(({ key }) => key).sort(),
        ...feed.items.map(({ key }) => key).sort(),
      ].join(' '),
  )
  const jobs = data?.jobs ?? []
  const remarks = useRemarks()
  const entries = entriesOf(feed?.working ?? [], jobs, current)
  const request = (action: Action) =>
    action.focus?.startsWith('request:')
      ? entries.find((entry) => entry.request === action.focus!.slice('request:'.length))
      : undefined
  const needs: Need[] = [
    ...entries
      .filter((entry) => entry.state === 'stalled')
      .map((entry) => ({
        key: 'stalled:' + entry.id,
        jobId: entry.job?.id ?? null,
        entry,
      })),
    ...(feed?.items ?? [])
      .map((action) => ({
        key: action.key,
        jobId: action.jobId,
        action,
        entry: request(action),
      }))
      .filter(({ entry }) => entry?.state !== 'stalled'),
  ]
  const groups = byOpportunity(needs)
  // What the list already asks for is not shown a second time as blocked work.
  const listed = (entry: Entry) =>
    needs.some(
      (need) =>
        need.entry === entry ||
        (entry.state === 'blocked' &&
          need.jobId === (entry.job?.id ?? null) &&
          need.action?.route === entry.to),
    )
  const working = entries.filter((entry) => entry.state !== 'last' && !listed(entry))
  const news = recent(feed?.done ?? [])
  const last = entries.filter((entry) => entry.state === 'last')
  const busy = update.isPending || !!feed?.working.some((work) => work.kind === 'mailCheck')
  // A part that could not be read may still be working. Whether work is paused is its own line.
  const unread = !!feed?.unknown.some((part) => part !== 'pause')
  const state = activityState({
    needs: needs.length,
    working: working.length,
    updates: news.length,
    problem: actions.isError || unread,
  })
  const paused = feed?.paused
  const summary =
    state === 'needs'
      ? m.action__title()
      : state === 'unknown'
        ? m.activity__unknown()
        : state === 'working'
          ? (working[0].summary ?? working[0].label)
          : state === 'arrived'
            ? m.activity__arrived()
            : m.activity__title()
  const pauseControls = feed && (
    <div className="space-y-2 py-2">
      {paused?.person && <p role="status">{m.action__paused()}</p>}
      {paused?.update && <p role="status">{m.action__pausedUpdate()}</p>}
      {!paused && <p role="status">{m.action__pauseUnknown()}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {/* When the state could not be read, both stay within reach. */}
        {!paused?.person && (
          <Button
            size="sm"
            variant="outline"
            disabled={pause.isPending}
            onClick={() => pause.mutate(true)}
          >
            {m.action__pause()}
          </Button>
        )}
        {(!paused || paused.person) && (
          <Button
            size="sm"
            variant={paused ? 'default' : 'outline'}
            disabled={pause.isPending}
            onClick={() => pause.mutate(false)}
          >
            {m.action__resume()}
          </Button>
        )}
      </div>
      {pause.isError && <p role="alert">{problem(pause.error, m.flow__error())}</p>}
    </div>
  )
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant={variants[state]}
          className="sm:w-44 xl:w-52"
          title={m.activity__title()}
        >
          {state === 'unknown' ? <CircleHelp aria-hidden /> : <StateMark state={state} />}
          <span
            role={state === 'needs' ? 'alert' : 'status'}
            title={summary}
            className="min-w-0 flex-1 truncate text-start max-sm:sr-only"
          >
            {asI18n(summary)}
          </span>
          {needs.length > 0 && <Badge variant="secondary">{needs.length}</Badge>}
          <ChevronDown className="max-sm:hidden" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} aria-label={m.activity__title()}>
        <div className="flex items-center justify-between">
          <PopoverTitle>{m.activity__title()}</PopoverTitle>
          <PopoverClose asChild>
            <Button size="icon-sm" variant="ghost" aria-label={m.job__close()}>
              <X />
            </Button>
          </PopoverClose>
        </div>
        {/* The viewport's own wrapper is a table, which would let long lines widen the tray. */}
        <ScrollArea className="flex max-h-96 flex-col [&>[data-slot=scroll-area-viewport]>div]:block!">
          <div className="divide-y pe-3 text-sm">
            {paused?.person && pauseControls}
            <section aria-labelledby="needs-you" className="py-2">
              <h3 id="needs-you" className="text-xs font-semibold tracking-wide uppercase">
                {needs.length ? m.action__count({ count: needs.length }) : m.action__title()}
              </h3>
              {(actions.isError || update.isError) && (
                <p role="alert">{problem(update.error, m.inbox__offline())}</p>
              )}
              {unread && <p role="status">{m.activity__unread()}</p>}
              {!needs.length && <p className="py-1 text-muted-foreground">{m.action__none()}</p>}
              {groups.map(({ jobId, items }) => {
                const job = jobs.find((j) => j.id === jobId)
                return (
                  <div key={jobId ?? 'app'} className="pt-2">
                    <p className="flex flex-wrap items-baseline gap-x-2 font-medium">
                      {job ? (
                        <>
                          <CompanyLink jobId={job.id} />
                          <span>{asI18n(job.title)}</span>
                        </>
                      ) : (
                        m.action__app()
                      )}
                    </p>
                    <ul>
                      {items.map((need) => (
                        <NeedRow key={need.key} need={need} job={job} />
                      ))}
                    </ul>
                  </div>
                )
              })}
            </section>
            {working.length > 0 && (
              <Section
                open
                view="activity:working"
                title={m.action__working({ count: working.length })}
              >
                {working.length > 5 && !each ? (
                  <ul>
                    {byOpportunity(
                      working.map((entry) => ({ jobId: entry.job?.id ?? null, entry })),
                    ).map(({ jobId, items }) => {
                      const labels = items.map(({ entry }) => entry.label).join(' · ')
                      return (
                        <li key={jobId ?? 'app'} className="truncate py-1">
                          {jobId ? <CompanyLink jobId={jobId} /> : m.action__app()} {asI18n(labels)}
                        </li>
                      )
                    })}
                    <li>
                      <Button size="sm" variant="ghost" onClick={() => showEach(true)}>
                        {m.activity__each()}
                      </Button>
                    </li>
                  </ul>
                ) : (
                  <ul className="divide-y">
                    {working.map((entry) => (
                      <EntryRow key={entry.id} entry={entry} />
                    ))}
                  </ul>
                )}
              </Section>
            )}
            {news.length + last.length > 0 && (
              <Section
                view="activity:done"
                title={m.action__done({ count: news.length + last.length })}
              >
                {news.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={update.isPending}
                    onClick={() => update.mutate({ ack: news[news.length - 1].sequence })}
                  >
                    {m.inbox__clear()}
                  </Button>
                )}
                <ul className="divide-y">
                  {news.map((e) => {
                    const job = jobs.find((j) => j.id === e.jobId)
                    const page = updatePage(e.kind)
                    const outcome = workflowOutcome(e.summary)
                    const when = new Date(e.occurredAt).toLocaleString([], {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })
                    return (
                      <li key={e.sequence} className="space-y-1 py-2">
                        <p>
                          {outcome
                            ? m[`done__${outcome}`]({ what: pageNames[page]() })
                            : asI18n(e.summary)}
                        </p>
                        {/* An email can be read long after it was sent, so its own date shows. */}
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {e.url && e.kind !== 'linkedinReply'
                            ? m.inbox__sent({ when })
                            : asI18n(when)}
                        </p>
                        <div className="flex flex-wrap items-baseline gap-2">
                          {job && (
                            <>
                              <CompanyLink jobId={job.id} />
                              <PopoverClose asChild>
                                <Button size="inline" variant="link" asChild>
                                  <Link to={page} search={{ jobId: job.id }}>
                                    {asI18n(job.title)}
                                  </Link>
                                </Button>
                              </PopoverClose>
                            </>
                          )}
                          {e.url && (
                            <Button size="inline" variant="link" asChild>
                              <a href={e.url} target="_blank" rel="noreferrer">
                                {e.kind === 'linkedinReply' ? m.flow__visit() : m.inbox__open()}
                              </a>
                            </Button>
                          )}
                        </div>
                      </li>
                    )
                  })}
                  {last.map((entry) => (
                    <EntryRow key={entry.id} entry={entry} />
                  ))}
                </ul>
              </Section>
            )}
            {/* They ask for nothing, so they never change the tray's state or its count. */}
            {remarks.length > 0 && (
              <Section view="activity:remarks" title={m.remark__title({ count: remarks.length })}>
                <ul className="divide-y">
                  {remarks.map((remark) => {
                    const job = jobs.find((j) => j.id === remark.jobId)
                    const at = new Date(remark.at).toLocaleString([], {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })
                    return (
                      <li key={remark.key} className="space-y-1 py-2">
                        <RemarkLine remark={remark} />
                        <div className="flex flex-wrap items-baseline gap-2 text-xs">
                          <span className="text-muted-foreground tabular-nums">{asI18n(at)}</span>
                          {job && (
                            <>
                              <CompanyLink jobId={job.id} />
                              <span>{asI18n(job.title)}</span>
                            </>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </Section>
            )}
            {feed?.mail.configured && (
              <div className="space-y-2 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !!refusal}
                    onClick={() => update.mutate({ check: true })}
                  >
                    {busy ? m.inbox__busy() : m.inbox__check()}
                  </Button>
                  {!!feed.mail.lastCheck && (
                    <span className="text-xs text-muted-foreground">
                      {m.inbox__last({
                        when: new Date(feed.mail.lastCheck).toLocaleString(),
                      })}
                    </span>
                  )}
                </div>
                <AssistantNotice feature="mail" />
              </div>
            )}
            {!paused?.person && pauseControls}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}
