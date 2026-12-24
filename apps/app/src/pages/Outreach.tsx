import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { useJob, isSubmitted, type Job } from '@/lib/tracker'
import { useEffect, useState } from 'react'
import {
  ImageOff,
  ArrowUpRight,
  Check,
  Clock3,
  Inbox,
  Mail,
  MessageSquare,
  RotateCcw,
  UserPlus,
  Users,
} from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@project/blocks/ui/avatar'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
export function Outreach() {
  const { job } = useJob()
  return job ? <Board job={job} key={job.id} /> : null
}
function Headshot({ name, photo }: { name: string; photo?: string }) {
  const url = photo
  const initials = name
    .split(' ')
    .map((w) => w[0])
    .join('')
  return (
    <Avatar size="lg">
      {url && <AvatarImage src={url} alt="" />}
      <AvatarFallback>{asI18n(initials)}</AvatarFallback>
    </Avatar>
  )
}
function Board({ job }: { job: Job }) {
  const client = useQueryClient()
  const jobId = job.id,
    queryKey = ['outreach', jobId]
  const query = useQuery({
    queryKey,
    queryFn: () => desktop.post('/editor/outreach', { jobId, action: 'read' }),
    refetchInterval: 3000,
  })
  const leads = query.data?.leads ?? []
  const [index, pick] = useState(0)
  const lead = leads[index]
  const [edit, setEdit] = useState<string>()
  const [seconds, tick] = useState(0)
  const mutation = useMutation({
    mutationFn: (action: 'edit' | 'find' | 'cancel' | 'approve' | 'photo') =>
      desktop.post('/editor/outreach', {
        jobId,
        action,
        id: lead?.id,
        revision: lead?.revision,
        text: edit ?? lead?.text,
      }),
    onMutate: async () => {
      await client.cancelQueries({ queryKey })
    },
    onSuccess: (data, action) => {
      client.setQueryData(queryKey, data)
      if (action === 'edit') setEdit((v) => (v === data.leads[index]?.text ? undefined : v))
      void client.invalidateQueries({ queryKey: ['tracker'] })
    },
  })
  const dirty = edit !== undefined
  usePendingEdit(dirty)
  const { mutate, isPending, isError } = mutation
  useEffect(() => {
    if (!dirty || isPending || isError) return
    const timer = setTimeout(() => mutate('edit'), 300)
    return () => clearTimeout(timer)
  }, [dirty, edit, isPending, isError, mutate])
  const deadline = query.data?.deadline ?? 0
  useEffect(() => {
    const update = () => tick(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)))
    update()
    if (deadline <= Date.now()) return
    const timer = setInterval(update, 500)
    return () => clearInterval(timer)
  }, [deadline])

  const count = leads.filter((l) => l.state === 'queued').length
  const queued = lead?.state === 'queued'
  const sent = lead?.state === 'sent' || lead?.state === 'replied'
  const invite = lead?.invite ?? lead?.connection !== 'connected'
  const text = edit ?? lead?.text ?? ''
  const locked = lead?.state === 'sending' || lead?.state === 'uncertain'
  const stats = [
    m.out__leads({ count: leads.length }),
    m.out__connectedCount({ count: leads.filter((l) => l.connection === 'connected').length }),
    m.out__sentCount({
      count: leads.filter((l) => l.state === 'sent' || l.state === 'replied').length,
    }),
    m.out__replies({ count: leads.filter((l) => l.state === 'replied').length }),
  ]
  return (
    <main className="mx-auto max-w-6xl space-y-5 px-5 py-7">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{m.out__title()}</h1>
          {query.data?.checked && (
            <p className="text-xs text-muted-foreground">
              {m.out__checked({ date: new Date(query.data.checked).toLocaleString() })}
            </p>
          )}
        </div>
        <Button
          size="sm"
          disabled={dirty || isPending || query.data?.busy}
          onClick={() => mutate('find')}
        >
          <RotateCcw />
          {query.data?.busy ? m.out__searching() : m.out__find()}
        </Button>
      </header>
      {(query.isError || isError) && (
        <p role="alert">
          {m.flow__error()}
          {dirty && <Button onClick={() => mutate('edit')}>{m.out__retry()}</Button>}
        </p>
      )}
      {query.data?.error && (
        <p role="alert">{query.data.error === 'empty' ? m.out__none() : m.out__failed()}</p>
      )}
      <Card variant="panel" className="flex-row flex-wrap items-center">
        {stats.map((s, i) => {
          const Icon = [Users, Check, Mail, MessageSquare][i]
          return (
            <div key={s} className="flex items-center gap-2 pe-4 text-sm font-medium">
              <Icon className="size-4 text-muted-foreground" />
              {s}
            </div>
          )
        })}
        <span
          role="status"
          className="ms-auto flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Clock3 className="size-4" />
          {count ? (seconds ? m.out__queue({ count, seconds }) : m.out__dispatch()) : m.out__idle()}
        </span>
      </Card>
      <div className="grid items-start gap-5 md:grid-cols-5">
        <section className="space-y-2 md:col-span-2">
          <h2 className="mb-3 text-lg font-semibold">{m.out__potential()}</h2>
          {!lead && (
            <p className="text-sm text-muted-foreground">
              {asI18n(job.lead)} {m.out__empty()}
            </p>
          )}
          {leads.map((l, i) => (
            <div className="relative" key={l.id}>
              <Button
                variant="outline"
                size="comment"
                aria-pressed={i === index}
                disabled={dirty || isPending}
                onClick={() => pick(i)}
              >
                <span className="flex w-full items-center gap-3 pe-8">
                  <Headshot name={l.name} photo={l.photo} />
                  <span>
                    <span className="block font-semibold">{asI18n(l.name)}</span>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {asI18n(l.role)}
                      {l.context && (
                        <span className="block font-medium text-foreground">
                          {asI18n(l.context)}
                        </span>
                      )}
                    </span>
                  </span>
                </span>
                <span className="flex w-full flex-wrap items-center gap-2 text-xs">
                  {l.connection !== 'none' && (
                    <span
                      className={
                        l.connection === 'connected' ? 'text-filled' : 'text-muted-foreground'
                      }
                    >
                      {l.connection === 'connected' ? m.out__connected() : m.out__pending()}
                    </span>
                  )}
                  <span className="font-normal text-muted-foreground">
                    {l.mutuals === null ? m.out__unknown() : m.out__mutuals({ count: l.mutuals })}
                  </span>
                  <span
                    className={
                      'ms-auto rounded px-2 py-1 ' +
                      (l.state === 'replied'
                        ? 'bg-score-high text-score-ink'
                        : l.state === 'queued'
                          ? 'bg-score-fair text-score-ink'
                          : 'bg-muted text-muted-foreground')
                    }
                  >
                    {m[`out__${l.state}`]()}
                  </span>
                </span>
              </Button>
              <Button className="absolute end-2 top-2" size="icon-sm" variant="ghost" asChild>
                <a
                  href={l.id}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={m.out__profile({ name: l.name })}
                >
                  <ArrowUpRight />
                </a>
              </Button>
            </div>
          ))}
        </section>
        {lead && (
          <section className="space-y-3 md:col-span-3">
            <h2 className="text-lg font-semibold">
              {sent ? m.out__conversation() : m.flow__draft()}
            </h2>
            <Card variant="panel">
              <div className="flex items-center gap-3">
                <Headshot key={lead.id} name={lead.name} photo={lead.photo} />
                <div className="me-auto">
                  <h3 className="font-semibold">{asI18n(lead.name)}</h3>
                  <p className="text-sm text-muted-foreground">{asI18n(lead.role)}</p>
                </div>
                {lead.photo && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={m.out__removePhoto()}
                    title={m.out__removePhoto()}
                    disabled={dirty || isPending}
                    onClick={() => mutate('photo')}
                  >
                    <ImageOff />
                  </Button>
                )}
                <span className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-xs font-medium">
                  {invite ? <UserPlus className="size-4" /> : <Mail className="size-4" />}
                  {invite ? m.out__invite() : m.out__direct()}
                </span>
              </div>
              {lead.context && <p className="text-sm font-medium">{asI18n(lead.context)}</p>}
              {lead.sentAt && (
                <p className="text-xs text-muted-foreground">
                  {(lead.sentAtApproximate ? m.out__approx : m.out__time)({
                    date: new Date(lead.sentAt).toLocaleString(undefined, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }),
                  })}
                </p>
              )}
              {sent ? (
                <p className="whitespace-pre-wrap rounded-lg bg-muted p-4 text-sm leading-6">
                  {asI18n(lead.text)}
                </p>
              ) : (
                <Textarea
                  aria-label={m.flow__message()}
                  rows={11}
                  maxLength={invite ? 200 : 6000}
                  value={text}
                  disabled={locked || queued || (isPending && !dirty)}
                  onChange={(e) => setEdit(e.target.value)}
                />
              )}
              {lead.reply && (
                <div className="space-y-2 border-s-2 border-filled ps-4 text-sm">
                  <p className="font-semibold text-filled">{m.out__reply()}</p>
                  <p>{asI18n(lead.reply)}</p>
                </div>
              )}
              {sent ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Inbox className="size-4" />
                  {lead.reply
                    ? m.out__stop()
                    : lead.connection === 'pending'
                      ? m.out__wait()
                      : m.out__monitor()}
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      {m.out__length({ count: text.length })}
                    </p>
                    {queued ? (
                      <Button
                        variant="outline"
                        disabled={isPending}
                        onClick={() => mutate('cancel')}
                      >
                        {m.out__cancel()}
                      </Button>
                    ) : (
                      <Button
                        variant="submitted"
                        disabled={
                          !isSubmitted(job) ||
                          dirty ||
                          isPending ||
                          lead.duplicate ||
                          lead.connection === 'pending' ||
                          lead.state !== 'draft' ||
                          !text.trim() ||
                          /\[\[|\]\]/.test(text) ||
                          text.length > (invite ? 200 : 6000)
                        }
                        onClick={() => mutate('approve')}
                      >
                        <Check />
                        {invite ? m.out__approveInvite() : m.out__approve()}
                      </Button>
                    )}
                  </div>
                  <p className="border-t pt-3 text-xs leading-5 text-muted-foreground">
                    {dirty
                      ? m.out__saving()
                      : lead.duplicate
                        ? m.out__duplicate()
                        : !isSubmitted(job)
                          ? m.out__submitted()
                          : lead.connection === 'pending'
                            ? m.out__wait()
                            : queued
                              ? m.out__queued()
                              : locked || lead.state === 'blocked'
                                ? m[`out__${lead.state}`]()
                                : m.out__batch()}
                  </p>
                </>
              )}
            </Card>
          </section>
        )}
      </div>
    </main>
  )
}
