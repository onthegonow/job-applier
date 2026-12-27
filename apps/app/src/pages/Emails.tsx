import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { problem } from '@/lib/preview'
import { jobName, type Job } from '@/lib/tracker'

const load = () => desktop.post('/mail/review', {})
type Mail = Awaited<ReturnType<typeof load>>['mail'][number]
const key = ['mail-review']
const kinds: Record<Mail['kind'], () => ReturnType<typeof m.mail__kindOther>> = {
  receipt: m.mail__kindReceipt,
  interview_requested: m.mail__kindInterviewRequested,
  interview_scheduled: m.mail__kindInterviewScheduled,
  interview_cancelled: m.mail__kindInterviewCancelled,
  offer: m.mail__kindOffer,
  rejection: m.mail__kindRejection,
  recruiter: m.mail__kindRecruiter,
  accepted: m.mail__kindAccepted,
  message: m.mail__kindMessage,
  other: m.mail__kindOther,
}
/** Brings a row into view and puts the keyboard on its first control. */
const reveal = (control: HTMLElement | null) => {
  control?.scrollIntoView({ block: 'center' })
  control?.focus()
}

export function Emails({ jobs }: { jobs: Job[] }) {
  const { focus } = useSearch({ from: '/app/' })
  const navigate = useNavigate()
  const client = useQueryClient()
  const { data, isError, refetch } = useQuery({ queryKey: key, queryFn: load })
  // The row the keyboard moves to once the one in hand is settled.
  const [next, setNext] = useState<string>()
  const [stale, setStale] = useState(false)
  const settle = useMutation({
    mutationFn: (input: { messageId: string; jobId: string | null }) =>
      desktop.post('/mail/settle', input),
    onSuccess: async ({ settled }) => {
      setStale(settled === 'already')
      // The link that led here has done its work. A later one can then point at a row again.
      if (focus) void navigate({ to: '/app', search: { tab: 'emails' }, replace: true })
      // Filing can move an application's status, so the tracker is read again too.
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['tracker'] }),
      ])
    },
  })
  if (isError) return <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
  if (!data) return m.job__loading()
  const { mail } = data
  const asked = focus?.startsWith('mail:') ? focus.slice(5) : undefined
  const target = asked ?? next
  const named = new Map(jobs.map((job) => [job.id, jobName(job)]))
  const choices = [...named].sort(([, a], [, b]) => a.localeCompare(b))
  const decide = (messageId: string, jobId: string | null) => {
    const at = mail.findIndex((each) => each.messageId === messageId)
    setNext((mail[at + 1] ?? mail[at - 1])?.messageId)
    settle.mutate({ messageId, jobId })
  }
  return (
    <div className="min-w-0 space-y-3 rounded-xl border bg-background p-3 shadow-sm">
      <p className="text-sm text-muted-foreground">{m.mail__intro()}</p>
      {(stale || (asked && !mail.some((each) => each.messageId === asked))) && (
        <p role="status" className="text-sm font-medium">
          {m.mail__done()}
        </p>
      )}
      {settle.isError && (
        <p role="alert" className="text-sm text-destructive">
          {problem(settle.error, m.mail__failed())}
        </p>
      )}
      {mail.length ? (
        <ul aria-label={m.mail__list()} className="divide-y">
          {mail.map((each) => (
            <Row
              key={each.messageId}
              mail={each}
              named={named}
              choices={choices}
              focused={each.messageId === target}
              busy={settle.isPending}
              decide={(jobId) => decide(each.messageId, jobId)}
            />
          ))}
        </ul>
      ) : (
        <p className="py-6 text-sm">{m.mail__empty()}</p>
      )}
    </div>
  )
}

function Row({
  mail,
  named,
  choices,
  focused,
  busy,
  decide,
}: {
  mail: Mail
  named: Map<string, string>
  choices: [string, string][]
  focused: boolean
  busy: boolean
  decide: (jobId: string | null) => void
}) {
  const [other, setOther] = useState('')
  const suggested = mail.suggested.filter((id) => named.has(id))
  const first = focused ? reveal : undefined
  const sent = new Date(mail.sentAt).toLocaleDateString()
  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="min-w-0 font-medium wrap-anywhere">{asI18n(mail.subject)}</p>
        <p className="text-muted-foreground tabular-nums">{asI18n(sent)}</p>
        <Button size="inline" variant="link" asChild>
          <a href={mail.url} target="_blank" rel="noreferrer">
            {m.inbox__open()}
          </a>
        </Button>
      </div>
      <p className="text-muted-foreground wrap-anywhere">{asI18n(mail.sender)}</p>
      <p className="wrap-anywhere">
        <span className="font-medium">{kinds[mail.kind]()}</span>
        {mail.movesForward === 'yes' && (
          <span className="ms-2 rounded-md bg-score-fair px-1.5 py-0.5 text-xs text-score-ink">
            {m.mail__forward()}
          </span>
        )}
        <span className="ms-2">{asI18n(mail.summary)}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">
          {suggested.length ? m.mail__suggested() : m.mail__none()}
        </span>
        {suggested.map((id, index) => {
          const name = named.get(id)!
          return (
            <Button
              key={id}
              ref={index ? undefined : first}
              size="sm"
              className="h-auto min-h-8 max-w-full whitespace-normal"
              variant={index ? 'outline' : 'default'}
              aria-label={m.mail__accept({ name })}
              disabled={busy}
              onClick={() => decide(id)}
            >
              {asI18n(name)}
            </Button>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          ref={suggested.length ? undefined : first}
          size="sm"
          className="max-w-72"
          aria-label={m.mail__other()}
          value={other}
          disabled={busy}
          onChange={(event) => setOther(event.target.value)}
        >
          <NativeSelectOption value="">{m.mail__choose()}</NativeSelectOption>
          {choices.map(([id, name]) => (
            <NativeSelectOption key={id} value={id}>
              {asI18n(name)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button size="sm" variant="outline" disabled={busy || !other} onClick={() => decide(other)}>
          {m.mail__file()}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(null)}>
          {m.mail__dismiss()}
        </Button>
      </div>
    </li>
  )
}
