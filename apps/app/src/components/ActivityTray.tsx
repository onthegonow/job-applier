import { problem } from '@/lib/preview'
import { desktop } from '@/lib/desktop'
import { useQueries, useQuery, useMutation } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  CheckCircle2,
  ChevronDown,
  Clock3,
  Inbox,
  LoaderCircle,
  TriangleAlert,
  X,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@project/blocks/ui/button'
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@project/blocks/ui/popover'
import { m, asI18n } from '@/i18n/messages'
import { activityState, browserProgress, readyToSubmit } from '@/lib/activity'
import type { Job, TrackerData } from '@/lib/tracker'
import { CompanyLink } from './CompanySheet'
import { StateMark } from './Logo'
import { useAutomationRefusal } from '@/lib/provider'
import { AssistantNotice } from './AssistantNotice'
import { RequestNotice } from './editor/BrowserRequest'
import { codexStatus, ThreadLink } from './editor/CodexStatus'
import { ReviewAndSubmit } from './editor/ReviewAndSubmit'

type Entry = {
  id: string
  job: Job
  to: '/app/forms' | '/app/outreach' | '/app/resume' | '/app/letters'
  state: 'running' | 'queued' | 'blocked' | 'stalled' | 'ready' | 'last'
  label: string
  summary?: string
  detail: ReactNode
}

const variants = {
  idle: 'outline',
  working: 'working',
  arrived: 'arrived',
  needs: 'attention',
} as const
const rank = { stalled: 0, blocked: 2, running: 1, queued: 3, ready: 4, last: 5 }
const icons = {
  stalled: TriangleAlert,
  blocked: TriangleAlert,
  running: LoaderCircle,
  queued: Clock3,
  ready: CheckCircle2,
  last: Inbox,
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
              {m.activity__fields({ done: progress.done, total: progress.total })}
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
    const ready = readyToSubmit(job)
    if (
      ready ||
      (current?.id === job.id && !job.requests.length && (job.lastAction || job.threadId))
    ) {
      entries.push({
        id: 'last:' + job.id,
        job,
        label: ready ? m.activity__ready() : m.activity__last(),
        to: '/app/forms',
        state: ready ? 'ready' : 'last',
        detail: (
          <>
            {job.lastAction && (
              <p className="text-sm text-muted-foreground">{asI18n(job.lastAction)}</p>
            )}
            <div className="flex flex-wrap items-center gap-1">
              {ready && <ReviewAndSubmit job={job} />}
              {job.threadId && <ThreadLink id={job.threadId} />}
            </div>
          </>
        ),
      })
    }
  }
  const priority = (entry: Entry) =>
    entry.state === 'ready' && entry.job.id === current?.id ? 1.5 : rank[entry.state]
  entries.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      Number(b.job.id === current?.id) - Number(a.job.id === current?.id),
  )
  return entries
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
  const update = useMutation({
    mutationFn: (params: { check?: boolean; ack?: number }) =>
      desktop.post('/editor/events', { session, ...params }),
    onSuccess: () => feed.refetch(),
  })
  const events = feed.data?.events ?? []
  const busy = feed.data?.busy || update.isPending
  const offline = feed.isError || update.isError
  const first = entries[0]
  const actions = entries.filter((e) => e.state === 'ready').length
  const count = events.length + (actions || entries.filter((e) => e.state !== 'last').length)
  const failing = offline || !!feed.data?.error
  const state = activityState(first?.state, events, failing)
  const ready = first?.state === 'ready' && !failing
  const warning = state === 'needs' && !ready
  const stuck = first?.state === 'stalled' || first?.state === 'blocked'
  const summary =
    ((stuck || !warning) && first?.summary) ||
    (warning
      ? m.activity__attention()
      : state === 'arrived'
        ? m.activity__arrived()
        : state === 'idle'
          ? m.activity__title()
          : first.label)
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
          <span role={warning ? 'alert' : 'status'} className="min-w-0 flex-1 truncate text-start">
            {asI18n(summary)}
          </span>
          {count > 0 && <span className="tabular-nums">{count}</span>}
          <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} aria-label={m.activity__title()}>
        <div className="flex items-center justify-between">
          <PopoverTitle>{m.activity__title()}</PopoverTitle>
          {actions > 0 && (
            <span className="ms-auto text-xs font-medium">
              {actions === 1 ? m.activity__one() : m.activity__many({ count: actions })}
            </span>
          )}
          <PopoverClose asChild>
            <Button size="icon-sm" variant="ghost" aria-label={m.job__close()}>
              <X />
            </Button>
          </PopoverClose>
        </div>
        <div className="max-h-80 divide-y overflow-auto text-sm">
          <div className="space-y-2 py-2">
            <div className="flex flex-wrap gap-1">
              {feed.data?.configured && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !!refusal}
                  onClick={() => update.mutate({ check: true })}
                >
                  {busy ? m.inbox__busy() : m.inbox__check()}
                </Button>
              )}
              {events.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ ack: events[events.length - 1].sequence })}
                >
                  {m.inbox__clear()}
                </Button>
              )}
            </div>
            {feed.data?.configured && <AssistantNotice feature="mail" />}
            {offline ? (
              <p role="alert">{problem(update.error, m.inbox__offline())}</p>
            ) : feed.data?.error ? (
              <p role="alert">{m.inbox__error()}</p>
            ) : (
              !!feed.data?.lastCheck && (
                <p className="text-xs text-muted-foreground">
                  {m.inbox__last({ when: new Date(feed.data.lastCheck).toLocaleString() })}
                </p>
              )
            )}
          </div>
          {events.map((e) => {
            const job = data?.jobs.find((j) => j.id === e.jobId)
            return (
              <div key={e.sequence} className="space-y-1 py-2">
                <p>{asI18n(e.summary)}</p>
                <div className="flex flex-wrap items-baseline gap-2">
                  {job ? (
                    <>
                      <CompanyLink jobId={job.id} />
                      <PopoverClose asChild>
                        <Button size="inline" variant="link" asChild>
                          <Link
                            to={
                              [
                                'message',
                                'invitation',
                                'accepted',
                                'linkedinReply',
                                'outreachFailure',
                              ].includes(e.kind)
                                ? '/app/outreach'
                                : '/app/forms'
                            }
                            search={{ jobId: job.id }}
                          >
                            {asI18n(job.title)}
                          </Link>
                        </Button>
                      </PopoverClose>
                    </>
                  ) : e.url ? (
                    m.inbox__review()
                  ) : null}
                  {e.url && (
                    <Button size="inline" variant="link" asChild>
                      <a href={e.url} target="_blank" rel="noreferrer">
                        {e.kind === 'linkedinReply' ? m.flow__visit() : m.inbox__open()}
                      </a>
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
          {!count && <p className="py-2 text-muted-foreground">{m.activity__idle()}</p>}
          {entries.map(({ job, id, label, to, detail, state }) => {
            const Icon = icons[state]
            return (
              <div key={id} className="space-y-2 py-3">
                <div
                  className={
                    state === 'ready'
                      ? 'flex items-center gap-2 rounded-md bg-attention px-2 py-1 font-medium text-white'
                      : 'flex items-center gap-2 font-medium'
                  }
                >
                  <Icon
                    className={
                      state === 'stalled' || state === 'blocked'
                        ? 'size-4 text-attention'
                        : 'size-4'
                    }
                  />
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
              </div>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
