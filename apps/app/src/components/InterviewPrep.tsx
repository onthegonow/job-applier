import { useEffect, useId, useRef, useState } from 'react'
import type { I18nString } from '@pikku/react'
import { useQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { CompanyIn } from '@/components/CompanySheet'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useInterviews } from '@/lib/interviews'
import { focused } from '@/lib/landing'
import { jobName, useTracker } from '@/lib/tracker'
import { interviewing } from '../../../../packages/functions/src/job-applier/application-status'

const read = (jobId: string) => desktop.post('/interviews/prep', { jobId })
type Sheet = Awaited<ReturnType<typeof read>>
type Row = Sheet['practise'][number] | Sheet['needs'][number] | Sheet['asked'][number]

/** What to read before the next round: computed from the earlier rounds' saved readings. */
export function InterviewPrep() {
  const id = useId()
  const target = focused(useSearch({ from: '/app/interviews' }).focus, 'prep')
  const { data: tracker } = useTracker()
  const { data: interviews } = useInterviews()
  const [choice, choose] = useState<{ from?: string; jobId: string }>()
  const attached = new Set(interviews?.interviews.map((each) => each.jobId))
  const jobs =
    tracker?.jobs.filter(
      (job) =>
        job.id === target ||
        (!job.hiddenFromTracker && (interviewing.includes(job.status) || attached.has(job.id))),
    ) ?? []
  // A new link from Needs you wins over an earlier choice. Otherwise the scheduled one is shown.
  const jobId =
    (choice && choice.from === target ? choice.jobId : undefined) ??
    target ??
    jobs.find((job) => job.status === 'Interview Scheduled')?.id ??
    ''
  const sheet = useQuery({
    queryKey: ['interviews', 'prep', jobId],
    queryFn: () => read(jobId),
    enabled: !!jobId,
  })
  const region = useRef<HTMLDivElement>(null)
  const landed = useRef<string>(undefined)
  const ready = sheet.data?.jobId === target
  useEffect(() => {
    // Once for each link: a sheet read again must not take the keyboard back.
    if (!target || !ready || landed.current === target) return
    landed.current = target
    region.current?.scrollIntoView({ block: 'start' })
    region.current?.focus({ preventScroll: true })
  }, [target, ready])
  if (!jobs.length) return null
  const job = jobs.find((each) => each.id === jobId)
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <h2 id={id} className="me-auto text-lg font-semibold">
          {m.interview__prep()}
        </h2>
        <NativeSelect
          className="max-w-72"
          aria-label={m.interview__prepPick()}
          value={jobId}
          onChange={(event) => choose({ from: target, jobId: event.target.value })}
        >
          <NativeSelectOption value="">{m.interview__prepNone()}</NativeSelectOption>
          {jobs.map((each) => {
            const label = jobName(each)
            return (
              <NativeSelectOption key={each.id} value={each.id}>
                {asI18n(label)}
              </NativeSelectOption>
            )
          })}
        </NativeSelect>
        <Button
          size="sm"
          variant="outline"
          disabled={!sheet.data?.hasReading}
          onClick={() => window.print()}
        >
          {m.interview__prepPrint()}
        </Button>
      </div>
      {sheet.isError && (
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <p role="alert" className="text-sm text-destructive">
            {m.interview__prepFailed()}
          </p>
          <Button size="sm" variant="outline" onClick={() => void sheet.refetch()}>
            {m.job__retry()}
          </Button>
        </div>
      )}
      {jobId && sheet.data && (
        <Card
          ref={region}
          variant="panel"
          role="region"
          tabIndex={-1}
          aria-labelledby={id + 'sheet'}
        >
          <div className="space-y-5">
            <div>
              <h3 id={id + 'sheet'} className="text-base font-semibold">
                <CompanyIn
                  size="words-base"
                  text={(company) =>
                    m.interview__prepFor({
                      name: job ? jobName({ ...job, company }) : company,
                    })
                  }
                  jobId={jobId}
                  name={sheet.data.company}
                />
              </h3>
              <p className="text-sm text-muted-foreground">
                {m.interview__prepStatus({ status: sheet.data.status })}
              </p>
            </div>
            {sheet.data.hasReading ? (
              <Lists sheet={sheet.data} />
            ) : (
              <p className="text-sm">{m.interview__prepEmpty()}</p>
            )}
          </div>
        </Card>
      )}
    </section>
  )
}

const day = (time: string) => new Date(time).toLocaleDateString([], { dateStyle: 'medium' })
const roundName = (round: string) => (round ? asI18n(round) : m.interview__prepNoRound())

function Lists({ sheet }: { sheet: Sheet }) {
  const { rounds, practise, needs, asked } = sheet
  return (
    <>
      <Part title={m.interview__prepRounds({ count: rounds.length })}>
        {rounds.map((each) => {
          const name = [each.round || each.title, each.startedAt && day(each.startedAt)]
            .filter(Boolean)
            .join(' · ')
          return (
            <li key={each.interviewId} className="text-sm">
              {each.read
                ? m.interview__prepRound({
                    name,
                    questions: each.questions,
                    requirements: each.requirements,
                  })
                : m.interview__prepRoundUnread({ name })}
            </li>
          )
        })}
      </Part>
      <Part title={m.interview__prepPractise({ count: practise.length })}>
        {practise.map((row) => (
          <Entry
            key={row.interviewId + row.id}
            row={row}
            state={
              row.state === 'unanswered'
                ? m.interview__unanswered()
                : row.state === 'partial'
                  ? m.interview__partial()
                  : m.interview__notCaptured()
            }
            urgent={row.state === 'unanswered'}
          >
            {row.missed.length > 0 && row.state !== 'unanswered' && (
              <div className="text-sm">
                <p className="font-medium">{m.interview__prepMissed()}</p>
                <ul className="list-disc ps-5">
                  {row.missed.map((part) => (
                    <li key={part}>{asI18n(part)}</li>
                  ))}
                </ul>
              </div>
            )}
          </Entry>
        ))}
      </Part>
      <Part title={m.interview__prepNeeds({ count: needs.length })}>
        {needs.map((row) => (
          <Entry
            key={row.interviewId + row.id}
            row={row}
            state={
              row.state === 'unanswered'
                ? m.interview__prepNotYet()
                : row.state === 'partial'
                  ? m.interview__prepPartly()
                  : m.interview__prepAddressed()
            }
            urgent={row.state === 'unanswered'}
          />
        ))}
      </Part>
      <Part title={m.interview__prepAsked({ count: asked.length })}>
        {asked.map((row) => (
          <Entry key={row.interviewId + row.id} row={row} />
        ))}
      </Part>
    </>
  )
}

function Part({ title, children }: { title: I18nString; children: React.ReactNode[] }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h4 id={id} className="text-sm font-semibold">
        {title}
      </h4>
      {children.length ? (
        <ul className="space-y-3">{children}</ul>
      ) : (
        <p className="text-sm text-muted-foreground">{m.interview__prepNothing()}</p>
      )}
    </section>
  )
}

function Entry({
  row,
  state,
  urgent,
  children,
}: {
  row: Row
  state?: I18nString
  urgent?: boolean
  children?: React.ReactNode
}) {
  return (
    <li className="space-y-1 border-s-2 ps-3 break-inside-avoid">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <p className="min-w-0 font-medium wrap-anywhere">{asI18n(row.text)}</p>
        {state && <Badge variant={urgent ? 'default' : 'secondary'}>{state}</Badge>}
        <span className="text-xs text-muted-foreground">
          {m.interview__prepFrom({ round: roundName(row.round) })}
        </span>
      </div>
      {row.quotes.map((quote) => (
        <blockquote
          key={quote.segmentId + quote.text}
          className="text-sm wrap-anywhere text-muted-foreground"
        >
          {m.interview__quote({ text: quote.text })}
        </blockquote>
      ))}
      {row.answer ? (
        <p className="text-sm wrap-anywhere">{m.interview__prepSaid({ answer: row.answer })}</p>
      ) : (
        <p className="text-sm">{m.interview__noAnswer()}</p>
      )}
      {children}
    </li>
  )
}
