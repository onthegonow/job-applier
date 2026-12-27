import { problem } from '@/lib/preview'
import { Disclosure } from '@/components/Disclosure'
import { stateText, useActions, workLabel } from '@/components/ActivityTray'
import { CompanyLink } from '@/components/CompanySheet'
import { WorkRow } from '@/components/WorkRow'
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { Archive, ArrowUpRight, FileCheck2, RefreshCw } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@project/blocks/ui/card'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { asI18n, m } from '@/i18n/messages'
import { apiUrl } from '@/lib/api'
import { desktop } from '@/lib/desktop'
import { onlyPaper, useOnboarding } from '@/lib/onboarding'
import { percentDone } from '@/lib/activity'
import { focused, useLanding } from '@/lib/landing'
import { useTracker } from '@/lib/tracker'

const rememberedRun = 'job-applier:workflow-run'
const runIdPattern = /^[A-Za-z0-9_-]{1,128}$/
const activeStatuses = new Set([
  'pending',
  'created',
  'scheduled',
  'queued',
  'running',
  'suspended',
])
const readRun = (runId: string) => desktop.get('/job-applier/runs/:runId', { runId })
const loadCheckedPostings = () => desktop.get('/job-applier/selected', {})
const loadRequirements = (jobId: string) =>
  desktop.get('/job-applier/requirements/:jobId', { jobId })
const createIntake = () => desktop.post('/scout/intakes', {})
const startDiscovery = (batchId: string) => desktop.post('/job-applier/runs/discovery', { batchId })
const startApplication = (payload: {
  jobId: string
  region?: 'EU' | 'US'
  source: 'tracker' | 'manual'
}) => desktop.post('/job-applier/runs/application', payload)
const decideReview = (payload: { runId: string; approve: boolean; resumeSha256: string }) =>
  desktop.post('/job-applier/runs/:runId/review', payload)

type Run = Awaited<ReturnType<typeof readRun>>

function statusLabel(status: string) {
  switch (status) {
    case 'created':
    case 'scheduled':
    case 'queued':
    case 'pending':
      return m.run__queued()
    case 'running':
      return m.run__running()
    case 'suspended':
      return m.run__suspended()
    case 'succeeded':
    case 'completed':
      return m.run__completed()
    case 'failed':
      return m.run__failed()
    case 'cancelled':
      return m.run__cancelled()
    default:
      return asI18n(status)
  }
}

function outcomeLabel(outcome: 'reviewed' | 'declined' | 'expired' | 'changed') {
  switch (outcome) {
    case 'reviewed':
      return m.run__reviewed()
    case 'declined':
      return m.run__declined()
    case 'expired':
      return m.run__expired()
    case 'changed':
      return m.run__changed()
  }
}

function getRememberedRun() {
  try {
    return window.localStorage.getItem(rememberedRun) ?? ''
  } catch {
    return ''
  }
}

export function Workflows() {
  const [runId, setRunId] = useState(getRememberedRun)
  const [search, setSearch] = useState(runId)
  const selectRun = (id: string) => {
    setRunId(id)
    setSearch(id)
    try {
      window.localStorage.setItem(rememberedRun, id)
    } catch {
      // The selected run still works when browser storage is unavailable.
    }
  }

  // A link from the Needs-you list names the run that waits for an answer.
  const named = focused(useSearch({ from: '/app/workflows' }).focus, 'run')
  const asked = named && runIdPattern.test(named) ? named : undefined
  useLanding(asked, true, () => asked && selectRun(asked))

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-20 md:pb-6">
      <h1 className="pt-4 text-xl font-semibold">{m.nav__runs()}</h1>
      <WorkingCard />
      <div className="grid items-start gap-4 md:grid-cols-2">
        <DiscoveryCard onStart={selectRun} />
        <ApplicationCard onStart={selectRun} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{m.run__timeline()}</CardTitle>
        </CardHeader>
        <CardContent layout="stack">
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (runIdPattern.test(search.trim())) selectRun(search.trim())
            }}
          >
            <Input
              className="min-w-32 flex-1"
              aria-label={m.run__id()}
              placeholder={m.run__id()}
              value={search}
              maxLength={128}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
            <Button type="submit" variant="outline" disabled={!runIdPattern.test(search.trim())}>
              {m.run__load()}
            </Button>
          </form>
          {runId ? (
            <RunTimeline key={runId} runId={runId} asked={runId === asked} />
          ) : (
            <p className="text-sm text-muted-foreground">{m.run__empty()}</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/** Everything under way now, one row for each piece of work, so work side by side is seen as such. */
function WorkingCard() {
  const { data, isError } = useActions()
  const jobs = useTracker().data?.jobs ?? []
  const order = ['running', 'waiting', 'queued', 'unknown', 'blocked']
  const working = [...(data?.working ?? [])].sort(
    (a, b) => order.indexOf(a.state) - order.indexOf(b.state),
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.action__working({ count: working.length })}</CardTitle>
      </CardHeader>
      <CardContent>
        {(isError || !!data?.unknown.some((part) => part !== 'pause')) && (
          <p role="status" className="text-sm">
            {m.activity__unread()}
          </p>
        )}
        <ul className="divide-y text-sm">
          {working.map((work) => {
            const job = jobs.find(({ id }) => id === work.jobId)
            return (
              <WorkRow
                key={work.key}
                state={work.state}
                label={workLabel(work)}
                note={work.step ?? stateText(work)}
                percent={percentDone(work)}
                where={
                  job && (
                    <>
                      <CompanyLink jobId={job.id} />
                      <Button size="inline" variant="link" asChild>
                        <Link to={work.route} search={{ jobId: job.id }}>
                          {asI18n(job.title)}
                        </Link>
                      </Button>
                    </>
                  )
                }
              />
            )
          })}
        </ul>
        {data && !isError && !working.length && (
          <p className="text-sm text-muted-foreground">{m.activity__idle()}</p>
        )}
      </CardContent>
    </Card>
  )
}

function DiscoveryCard({ onStart }: { onStart: (id: string) => void }) {
  const [batchId, setBatchId] = useState('')
  const intake = useMutation({
    mutationFn: createIntake,
    onSuccess: ({ batchId }) => setBatchId(batchId),
  })
  const discovery = useMutation({
    mutationFn: startDiscovery,
    onSuccess: ({ runId }) => onStart(runId),
  })
  const busy = intake.isPending || discovery.isPending

  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.run__discovery()}</CardTitle>
        <CardDescription>{m.run__discoveryDescription()}</CardDescription>
      </CardHeader>
      <CardContent layout="stack">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => intake.mutate()}>
            {m.run__createIntake()}
          </Button>
          {intake.data && (
            <Button asChild variant="link">
              <a
                href={apiUrl() + intake.data.path.replace(/^\/api\//, '/')}
                target="_blank"
                rel="noreferrer"
              >
                {m.run__openIntake()}
                <ArrowUpRight aria-hidden="true" />
              </a>
            </Button>
          )}
        </div>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/.test(batchId.trim()))
              discovery.mutate(batchId.trim())
          }}
        >
          <Label htmlFor="discovery-batch">{m.run__batch()}</Label>
          <Input
            id="discovery-batch"
            value={batchId}
            onChange={(event) => setBatchId(event.currentTarget.value)}
            maxLength={32}
          />
          <Button
            type="submit"
            disabled={busy || !/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/.test(batchId.trim())}
          >
            <Archive aria-hidden="true" />
            {m.run__archive()}
          </Button>
        </form>
        {(intake.isError || discovery.isError) && (
          <p role="alert" className="text-sm text-destructive">
            {problem(discovery.error ?? intake.error, m.run__discoveryError())}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

function ApplicationCard({ onStart }: { onStart: (id: string) => void }) {
  const [picked, setPicked] = useState('')
  const [manualId, setManualId] = useState('')
  const [region, setRegion] = useState<'' | 'EU' | 'US'>('')
  const only = onlyPaper(useOnboarding().data?.resume)
  const jobs = useQuery({
    queryKey: ['checked-local-jobs'],
    queryFn: loadCheckedPostings,
    refetchOnWindowFocus: true,
    retry: false,
  })
  const jobId = manualId.trim() || picked
  const validJob = /^[0-9]{1,24}$/.test(jobId)
  const prepare = useMutation({
    mutationFn: startApplication,
    onSuccess: ({ runId }) => onStart(runId),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.run__application()}</CardTitle>
        <CardDescription>{m.run__applicationDescription()}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (validJob)
              prepare.mutate({
                jobId,
                region: region || undefined,
                source: manualId.trim() ? 'manual' : 'tracker',
              })
          }}
        >
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="workflow-job">{m.run__checkedJobs()}</Label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={jobs.isFetching}
                onClick={() => {
                  void jobs.refetch()
                }}
              >
                {m.run__readChecked()}
              </Button>
            </div>
            <NativeSelect
              id="workflow-job"
              className="max-w-72"
              value={picked}
              disabled={jobs.isPending || prepare.isPending || !jobs.data?.jobs.length}
              onChange={(event) => {
                setPicked(event.currentTarget.value)
                setManualId('')
              }}
            >
              <NativeSelectOption value="">
                {jobs.isPending
                  ? m.job__loading()
                  : jobs.data?.jobs.length
                    ? m.run__chooseJob()
                    : m.run__noChecked()}
              </NativeSelectOption>
              {jobs.data?.jobs.map((job) => (
                <NativeSelectOption value={job.id} key={job.id}>
                  {picked === job.id
                    ? job.title
                    : m.run__jobTitle({ company: job.company, title: job.title })}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {picked && <CompanyLink jobId={picked} />}
            {jobs.isError && (
              <p className="text-sm text-muted-foreground">{m.run__readWithConnector()}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="manual-job-id">{m.run__localJobId()}</Label>
            <Input
              id="manual-job-id"
              inputMode="numeric"
              disabled={prepare.isPending}
              value={manualId}
              maxLength={24}
              onChange={(event) => {
                setManualId(event.currentTarget.value)
                setPicked('')
              }}
            />
            <p className="text-xs text-muted-foreground">{m.run__localJobHint()}</p>
          </div>
          {!only && (
            <div className="space-y-2">
              <Label htmlFor="workflow-region">{m.job__region()}</Label>
              <NativeSelect
                id="workflow-region"
                value={region}
                disabled={prepare.isPending}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  setRegion(value === 'EU' || value === 'US' ? value : '')
                }}
              >
                <NativeSelectOption value="">{m.run__auto()}</NativeSelectOption>
                <NativeSelectOption value="EU">{m.job__euRegion()}</NativeSelectOption>
                <NativeSelectOption value="US">{m.job__usRegion()}</NativeSelectOption>
              </NativeSelect>
            </div>
          )}
          <Button type="submit" disabled={!validJob || prepare.isPending}>
            <FileCheck2 aria-hidden="true" />
            {m.run__prepare()}
          </Button>
          {prepare.isError && (
            <p role="alert" className="text-sm text-destructive">
              {problem(prepare.error, m.run__applicationError())}
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  )
}

function RunTimeline({ runId, asked }: { runId: string; asked: boolean }) {
  const query = useQuery({
    queryKey: ['job-applier-run', runId],
    queryFn: () => readRun(runId),
    refetchInterval: (state) =>
      state.state.status !== 'error' && activeStatuses.has(state.state.data?.status ?? 'pending')
        ? 1400
        : false,
    retry: 1,
  })
  const run = query.data
  const review = useMutation({ mutationFn: decideReview, onSuccess: () => query.refetch() })
  const terminal = !!run && !activeStatuses.has(run.status)
  const landing = useLanding(asked ? runId : undefined, run && run.waitingForReview && !!run.review)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {run && (
          <strong role="status">
            {m.run__status({
              workflow:
                run.workflow === 'discoverOpportunities'
                  ? m.run__discovery()
                  : m.run__application(),
              status: statusLabel(run.status),
            })}
          </strong>
        )}
        <Button
          className="ms-auto"
          size="sm"
          variant="ghost"
          disabled={query.isFetching}
          onClick={() => {
            void query.refetch()
          }}
        >
          <RefreshCw aria-hidden="true" />
          {m.run__refresh()}
        </Button>
      </div>
      {landing.done && (
        <p role="status" className="text-sm text-muted-foreground">
          {m.out__alreadyDone()}
        </p>
      )}
      {query.isPending && <p role="status">{m.job__loading()}</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-destructive">
          {m.run__loadError()}
        </p>
      )}
      {run?.error && (
        <p role="alert" className="text-sm text-destructive">
          {asI18n(run.error)}
        </p>
      )}
      {!!run?.steps.length && (
        <ol className="divide-y rounded-md border">
          {run.steps.map((step, index) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
              key={step.name + index}
            >
              <span>{asI18n(step.name)}</span>
              <span className="text-muted-foreground">
                {step.attempts == null
                  ? statusLabel(step.status)
                  : m.run__stepAttempts({
                      status: statusLabel(step.status),
                      attempts: step.attempts,
                    })}
              </span>
            </li>
          ))}
        </ol>
      )}
      {run?.review && <Requirements jobId={run.review.jobId} />}
      {run?.waitingForReview && run.review && (
        <ReviewGate
          land={landing.ref}
          runId={runId}
          review={run.review}
          busy={review.isPending || review.isSuccess}
          error={review.error}
          onDecision={(approve) => {
            if (run.review) review.mutate({ runId, approve, resumeSha256: run.review.resumeSha256 })
          }}
        />
      )}
      {terminal && run.output && (
        <p role="status" className="text-sm">
          {'outcome' in run.output
            ? outcomeLabel(run.output.outcome)
            : m.run__archived({ count: run.output.jobIds.length })}
        </p>
      )}
    </div>
  )
}

function Requirements({ jobId }: { jobId: string }) {
  const query = useQuery({
    queryKey: ['workflow-requirements', jobId],
    queryFn: () => loadRequirements(jobId),
    retry: false,
  })
  const report = query.data
  return (
    <Disclosure panel label={m.run__requirements()}>
      {query.isPending && <p className="mt-2 text-sm text-muted-foreground">{m.job__loading()}</p>}
      {query.isError && (
        <p className="mt-2 text-sm text-muted-foreground">{m.run__requirementsError()}</p>
      )}
      {report && report.status !== 'ready' && (
        <p className="mt-2 text-sm text-muted-foreground">
          {report.status === 'stale' ? m.run__requirementsStale() : m.run__requirementsPending()}
        </p>
      )}
      {report?.status === 'ready' && (
        <ul className="mt-2 divide-y">
          {report.requirements.map((requirement) => (
            <li className="space-y-1 py-2 text-sm" key={requirement.id}>
              <p>{asI18n(requirement.text)}</p>
              {requirement.quote !== requirement.text && (
                <blockquote className="border-s-2 ps-2 text-muted-foreground">
                  {asI18n(requirement.quote)}
                </blockquote>
              )}
            </li>
          ))}
        </ul>
      )}
    </Disclosure>
  )
}

function ReviewGate({
  land,
  runId,
  review,
  busy,
  error,
  onDecision,
}: {
  land?: (item: HTMLElement | null) => void
  runId: string
  review: NonNullable<Run['review']>
  busy: boolean
  error: Error | null
  onDecision: (approve: boolean) => void
}) {
  return (
    <section
      ref={land}
      className="space-y-2 rounded-md border bg-muted/40 p-3"
      aria-label={m.run__needsReview()}
    >
      <h2 className="text-sm font-semibold">{m.run__needsReview()}</h2>
      <p className="text-sm text-muted-foreground">{m.run__reviewDescription()}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" asChild>
          <a
            target="_blank"
            rel="noreferrer"
            href={`${apiUrl()}/job-applier/runs/${encodeURIComponent(runId)}/resume`}
          >
            {m.run__openResume()}
            <ArrowUpRight aria-hidden="true" />
          </a>
        </Button>
        {review.letterVersion && (
          <Button variant="outline" size="sm" asChild>
            <a
              target="_blank"
              rel="noreferrer"
              href={'/app/letters?jobId=' + encodeURIComponent(review.jobId)}
            >
              {m.run__openLetter()}
              <ArrowUpRight aria-hidden="true" />
            </a>
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => onDecision(true)}>
          {m.run__approve()}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecision(false)}>
          {m.run__reject()}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {problem(error, m.run__decisionError())}
        </p>
      )}
    </section>
  )
}
