import { problem } from '@/lib/preview'
import { desktop } from '@/lib/desktop'
import { useQueries, useQuery, useMutation } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ChevronDown,
  CircleAlert,
  CircleDot,
  Clock3,
  Inbox,
  LoaderCircle,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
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
import { m, asI18n } from '@/i18n/messages'
import {
  activityState,
  age,
  browserProgress,
  byOpportunity,
  itemLink,
  readyToSubmit,
  recent,
  updatePage,
  workflowOutcome,
} from '@/lib/activity'
import type { Job, TrackerData } from '@/lib/tracker'
import { CompanyLink } from './CompanySheet'
import { StateMark } from './Logo'
import { useAutomationRefusal } from '@/lib/provider'
import { AssistantNotice } from './AssistantNotice'
import { RequestNotice } from './editor/BrowserRequest'
import { codexStatus, ThreadLink } from './editor/CodexStatus'
import { ReviewAndSubmit } from './editor/ReviewAndSubmit'

const readActions = () => desktop.post('/editor/actions', {})
type Action = Awaited<ReturnType<typeof readActions>>['items'][number]
type Entry = {
  id: string
  job: Job
  to: '/app/forms' | '/app/outreach' | '/app/resume' | '/app/letters'
  state: 'running' | 'queued' | 'blocked' | 'stalled' | 'last'
  label: string
  summary?: string
  detail: ReactNode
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
} as const
const rank = { stalled: 0, blocked: 2, running: 1, queued: 3, last: 5 }
const icons = {
  stalled: TriangleAlert,
  blocked: TriangleAlert,
  running: LoaderCircle,
  queued: Clock3,
  last: Inbox,
}
const pageNames = {
  '/app': m.nav__tracker,
  '/app/forms': m.nav__forms,
  '/app/outreach': m.nav__outreach,
  '/app/resume': m.nav__home,
  '/app/letters': m.nav__letters,
  '/app/workflows': m.nav__runs,
}

function useEntries(data?: TrackerData, current?: Job) {
  const jobs = data?.jobs ?? []
  const requests = jobs.flatMap((job) => job.requests.map((item) => ({ job, item })))
  const statuses = useQueries({
    queries: requests.map(({ job, item }) => codexStatus(job.id, item.token)),
  })
  const entries: Entry[] = []
  requests.forEach(({ job, item }, index) => {
    const status = statuses[index]
    const run = status.data
    const progress = browserProgress(run)
    const field = progress.current
    entries.push({
      id: item.token,
      job,
      to: item.kind === 'lead' ? '/app/outreach' : '/app/forms',
      label: m[`activity__${item.kind}`](),
      state: progress.stalled
        ? 'stalled'
        : status.isError || run?.state === 'blocked'
          ? 'blocked'
          : run?.state === 'running'
            ? 'running'
            : 'queued',
      summary: progress.stalled
        ? m.activity__stalled({ seconds: run!.idleSeconds! })
        : field && run?.state === 'running'
          ? m[`codex__${field.state}`]({ number: field.number })
          : undefined,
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
          <RequestNotice job={job} item={item} status={status} />
        </>
      ),
    })
  })
  for (const activity of data?.activity ?? []) {
    const job = jobs.find((j) => j.id === activity.jobId)
    if (!job) continue
    const letter = activity.document === 'letter'
    const document = letter ? m.nav__letters() : m.nav__home()
    const label =
      activity.kind === 'company'
        ? m.activity__company()
        : m[`activity__${activity.kind}`]({ document })
    entries.push({
      id: [job.id, activity.kind, activity.document].join(':'),
      job,
      label,
      state: activity.state,
      to: activity.kind === 'outreach' ? '/app/outreach' : letter ? '/app/letters' : '/app/resume',
      detail: (
        <div className="text-sm text-muted-foreground">
          {activity.step
            ? asI18n(activity.step)
            : activity.state === 'blocked'
              ? m.activity__attention()
              : activity.state === 'queued'
                ? m.run__queued()
                : m.run__running()}
          {activity.threadId && <ThreadLink id={activity.threadId} />}
        </div>
      ),
    })
  }
  for (const job of jobs) {
    if (job.letterPdf === 'pending' || job.letterPdf === 'failed') {
      entries.push({
        id: 'pdf:' + job.id,
        job,
        label: m.activity__pdf(),
        state: job.letterPdf === 'failed' ? 'blocked' : 'running',
        to: '/app/letters',
        detail: m[`flow__pdf_${job.letterPdf}`](),
      })
    }
    // A complete form is in the Needs-you list, so it is not repeated as the last update.
    if (
      !readyToSubmit(job) &&
      current?.id === job.id &&
      !job.requests.length &&
      (job.lastAction || job.threadId)
    ) {
      entries.push({
        id: 'last:' + job.id,
        job,
        label: m.activity__last(),
        to: '/app/forms',
        state: 'last',
        detail: (
          <>
            {job.lastAction && (
              <p className="text-sm text-muted-foreground">{asI18n(job.lastAction)}</p>
            )}
            {job.threadId && <ThreadLink id={job.threadId} />}
          </>
        ),
      })
    }
  }
  entries.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      Number(b.job.id === current?.id) - Number(a.job.id === current?.id),
  )
  return entries
}

function NeedRow({ need, job }: { need: Need; job?: Job }) {
  const { action, entry } = need
  const kind = action?.kind
  const text = !kind
    ? m.action__stalled()
    : kind === 'answers'
      ? m.action__answers({ count: action.count ?? 0 })
      : m[`action__${kind}`]()
  const Icon =
    !action || action.unknown
      ? TriangleAlert
      : action.deadline !== null
        ? Clock3
        : action.urgency === 'high'
          ? CircleAlert
          : CircleDot
  const link = action ? itemLink(action) : { to: entry!.to, search: { jobId: entry!.job.id } }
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
              ? m.action__due({
                  when: new Date(action.deadline).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                })
              : m[`action__${since!.unit}`]({ count: since!.count })}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 ps-6">
        <PopoverClose asChild>
          <Button size="sm" variant="outline" asChild>
            {/* Every item names its own screen, job and item. The pages check what they accept. */}
            <Link to={link.to} search={link.search as never}>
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

function EntryRow({ entry: { job, label, to, detail, state } }: { entry: Entry }) {
  const Icon = icons[state]
  return (
    <li className="space-y-2 py-2">
      <div className="flex items-center gap-2 font-medium">
        <Icon aria-hidden className={state === 'blocked' ? 'size-4 text-attention' : 'size-4'} />
        {asI18n(label)}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <CompanyLink jobId={job.id} />
        <PopoverClose asChild>
          <Button size="inline" variant="link" asChild>
            <Link to={to} search={{ jobId: job.id }}>
              {asI18n(job.title)}
            </Link>
          </Button>
        </PopoverClose>
      </div>
      {detail}
    </li>
  )
}

function Section({
  title,
  open,
  children,
}: {
  title: string
  open?: boolean
  children: ReactNode
}) {
  return (
    <Collapsible defaultOpen={open}>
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
  const entries = useEntries(data, current)
  const refusal = useAutomationRefusal()
  const session = 'activity-tray'
  const feed = useQuery({
    queryKey: ['agentUpdates', session],
    queryFn: () => desktop.post('/editor/events', { session }),
    refetchInterval: (q) => (q.state.data?.busy ? 3000 : 15000),
  })
  const actions = useQuery({
    queryKey: ['actions'],
    queryFn: readActions,
    refetchInterval: 10000,
  })
  const update = useMutation({
    mutationFn: (params: { check?: boolean; ack?: number }) =>
      desktop.post('/editor/events', { session, ...params }),
    onSuccess: () => feed.refetch(),
  })
  // The list is computed from saved state, so it is read again whenever that state changes.
  const { refetch } = actions
  useEffect(() => {
    void refetch()
  }, [data, feed.data, refetch])

  const jobs = data?.jobs ?? []
  const request = (action: Action) =>
    action.focus?.startsWith('request:')
      ? entries.find((entry) => entry.id === action.focus!.slice('request:'.length))
      : undefined
  const needs: Need[] = [
    ...entries
      .filter((entry) => entry.state === 'stalled')
      .map((entry) => ({
        key: 'stalled:' + entry.id,
        jobId: entry.job.id,
        entry,
      })),
    ...(actions.data?.items ?? [])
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
          need.jobId === entry.job.id &&
          need.action?.route === entry.to),
    )
  const working = entries.filter((entry) => entry.state !== 'last' && !listed(entry))
  const news = recent(feed.data?.events ?? [])
  const last = entries.filter((entry) => entry.state === 'last')
  const busy = feed.data?.busy || update.isPending
  const offline = feed.isError || update.isError || actions.isError
  const state = activityState({
    needs: needs.length,
    working: working.length,
    updates: news.length,
    problem: offline,
  })
  const summary =
    state === 'needs'
      ? needs.length
        ? m.action__title()
        : m.inbox__offline()
      : state === 'working'
        ? (working[0].summary ?? working[0].label)
        : state === 'arrived'
          ? m.activity__arrived()
          : m.activity__title()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant={variants[state]}
          className="w-48 sm:w-52"
          title={m.activity__title()}
        >
          <StateMark state={state} />
          <span
            role={state === 'needs' ? 'alert' : 'status'}
            className="min-w-0 flex-1 truncate text-start"
          >
            {asI18n(summary)}
          </span>
          {needs.length > 0 && <Badge variant="secondary">{needs.length}</Badge>}
          <ChevronDown />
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
        <div className="max-h-96 divide-y overflow-auto text-sm">
          <section aria-labelledby="needs-you" className="py-2">
            <h3 id="needs-you" className="text-xs font-semibold tracking-wide uppercase">
              {needs.length ? m.action__count({ count: needs.length }) : m.action__title()}
            </h3>
            {offline && <p role="alert">{problem(update.error, m.inbox__offline())}</p>}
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
            <Section open title={m.action__working({ count: working.length })}>
              {working.length > 5 ? (
                <ul>
                  {byOpportunity(working.map((entry) => ({ jobId: entry.job.id, entry }))).map(
                    ({ jobId, items }) => {
                      const labels = items.map(({ entry }) => entry.label).join(' · ')
                      return (
                        <li key={jobId} className="truncate py-1">
                          <CompanyLink jobId={items[0].entry.job.id} /> {asI18n(labels)}
                        </li>
                      )
                    },
                  )}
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
            <Section title={m.action__done({ count: news.length + last.length })}>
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
                  return (
                    <li key={e.sequence} className="space-y-1 py-2">
                      <p>
                        {outcome
                          ? m[`done__${outcome}`]({ what: pageNames[page]() })
                          : asI18n(e.summary)}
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
          {feed.data?.configured && (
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
                {!!feed.data.lastCheck && (
                  <span className="text-xs text-muted-foreground">
                    {m.inbox__last({
                      when: new Date(feed.data.lastCheck).toLocaleString(),
                    })}
                  </span>
                )}
              </div>
              <AssistantNotice feature="mail" />
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
