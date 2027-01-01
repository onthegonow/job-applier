import { useId } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { CompanyIn } from '@/components/CompanySheet'
import { asI18n, m } from '@/i18n/messages'
import { SaveState } from '@/components/settings/SaveState'
import { byField, refusal, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import {
  readReplies,
  replyKey,
  useInterviewReplies,
  useRefreshReplies,
  type InterviewReply,
  type Replies,
} from '@/lib/interviews'
import { focused, useLanding } from '@/lib/landing'
import { whatFailed } from '@/lib/preview'
import { jobName, useTracker } from '@/lib/tracker'

const waits = (reply?: InterviewReply) => reply?.state === 'review' || reply?.state === 'uncertain'
const underWay = ({ state }: InterviewReply) => state === 'proposing' || state === 'sending'
const when = (time: string | number) =>
  new Date(time).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' })

/** Replies to interview requests that wait for the person, are being prepared or are being sent. */
export function InterviewReplies() {
  const target = focused(useSearch({ from: '/app/interviews' }).focus, 'reply')
  const { data } = useInterviewReplies()
  const { data: tracker } = useTracker()
  const landing = useLanding(target, data && waits(data.replies.find(({ id }) => id === target)))
  const shown = data?.replies.filter((each) => waits(each) || underWay(each)) ?? []
  if (!shown.length && !landing.done) return null
  return (
    <section aria-labelledby="interview-replies" className="space-y-3">
      <h2 id="interview-replies" className="text-lg font-semibold">
        {m.interview__replies()}
      </h2>
      {landing.done && (
        <p role="status" className="text-sm text-muted-foreground">
          {m.out__alreadyDone()}
        </p>
      )}
      {shown.map((reply) => {
        const job = tracker?.jobs.find((each) => each.id === reply.jobId)
        const name = job && jobName(job)
        return (
          <Card
            key={reply.id}
            variant="panel"
            ref={reply.id === target ? landing.ref : undefined}
            aria-label={name ? asI18n(name) : m.interview__replies()}
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              {job && (
                <h3 className="font-medium">
                  <CompanyIn
                    size="words-base"
                    text={(company) => m.interview__replyJob({ company, title: job.title })}
                    jobId={job.id}
                  />
                </h3>
              )}
              <p className="min-w-0 flex-1 text-sm wrap-anywhere text-muted-foreground">
                {m.interview__replyFrom({ sender: reply.sender, subject: reply.subject })}
              </p>
              <Button size="sm" variant="link" asChild>
                <a href={reply.url} target="_blank" rel="noreferrer">
                  {m.interview__replyEmail()}
                </a>
              </Button>
            </div>
            {reply.state === 'proposing' ? (
              <p role="status" className="text-sm">
                {m.interview__replyProposing()}
              </p>
            ) : reply.state === 'sending' ? (
              <p role="status" className="text-sm">
                {m.interview__replySending()}
              </p>
            ) : (
              <Review reply={reply} />
            )}
          </Card>
        )
      })}
    </section>
  )
}

function Review({ reply }: { reply: InterviewReply }) {
  const field = useId()
  const refresh = useRefreshReplies()
  const { id } = reply
  const find = ({ replies }: Replies) => replies.find((each) => each.id === id)
  const { now, change, flush, ...saving } = useAutosave<{ draft: string }, Replies>({
    name: 'reply:' + id,
    queryKey: replyKey,
    view: { replies: [reply] },
    read: readReplies,
    saved: (view) => ({ draft: find(view)?.draft ?? '' }),
    merge: byField,
    send: async ({ draft }, view) => {
      const kept = find(view)
      // Answered meanwhile, so there is no draft left to change.
      if (kept?.state !== 'review') return view
      const { revision } = await desktop.post('/interviews/reply-draft', {
        id,
        revision: kept.revision,
        draft,
      })
      const saved = { ...kept, draft, revision }
      return { replies: view.replies.map((each) => (each === kept ? saved : each)) }
    },
  })
  const typed = useTyped<'draft'>('reply-text:' + id, (_field, text) => {
    if (!text.trim()) return m.targets__needsText()
    change(() => ({ draft: text.trim() }))
  })
  const draft = typed.text('draft', now?.draft ?? '')
  const act = useMutation({
    mutationFn: async (action: 'approve' | 'decline' | 'wentOut' | 'didNot') => {
      if (action === 'wentOut' || action === 'didNot')
        return desktop.post('/interviews/reply-outcome', { id, sent: action === 'wentOut' })
      if (action === 'decline')
        return desktop.post('/interviews/reply-decision', {
          id,
          approve: false,
          revision: reply.revision,
        })
      // The yes is for the text on screen. It names the revision that holds exactly that text.
      typed.settle()
      const saved = find(await flush())
      if (saved?.draft.trim() !== draft.trim()) throw refusal(m.targets__changedElsewhere())
      await desktop.post('/interviews/reply-decision', {
        id,
        approve: true,
        revision: saved.revision,
      })
    },
    onSettled: refresh,
  })
  const failed = act.isError && (
    <p role="alert" className="text-sm text-destructive">
      {whatFailed(act.error, m.interview__replyFailed())}
    </p>
  )
  if (reply.state === 'uncertain')
    return (
      <>
        <p className="text-sm">{m.interview__replyUncertain()}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate('wentOut')}>
            {m.out__wentOut()}
          </Button>
          <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate('didNot')}>
            {m.out__didNot()}
          </Button>
        </div>
        {failed}
      </>
    )
  return (
    <>
      <div className="text-sm">
        <p className="font-medium">{m.interview__replyTimes()}</p>
        {reply.times.length ? (
          <ul className="list-disc ps-5">
            {reply.times.map(({ start }) => {
              const time = when(start)
              return <li key={start}>{asI18n(time)}</li>
            })}
          </ul>
        ) : (
          <p>{m.interview__replyNoTimes()}</p>
        )}
      </div>
      <div className="space-y-1">
        <Label htmlFor={field}>{m.interview__replyDraft()}</Label>
        <Textarea
          id={field}
          rows={8}
          maxLength={4000}
          value={draft}
          readOnly={act.isPending}
          aria-invalid={!!typed.problems.draft}
          aria-describedby={field + '-note'}
          onChange={(event) => {
            act.reset()
            typed.type('draft', event.target.value)
          }}
          onBlur={() => typed.leave('draft')}
        />
        {typed.problems.draft && (
          <p role="alert" className="text-sm text-destructive">
            {typed.problems.draft}
          </p>
        )}
        <p id={field + '-note'} className="text-xs text-muted-foreground">
          {m.interview__replyNote()}
        </p>
      </div>
      <SaveState {...saving} saved />
      <div className="flex flex-wrap gap-2">
        <Button disabled={act.isPending || !draft.trim()} onClick={() => act.mutate('approve')}>
          {m.interview__replyApprove()}
        </Button>
        <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate('decline')}>
          {m.interview__replyDecline()}
        </Button>
      </div>
      {failed}
    </>
  )
}
