import { problem } from '@/lib/preview'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { useJob, isSubmitted, type Job } from '@/lib/tracker'
import { useSearch } from '@tanstack/react-router'
import { useEffect, useId, useRef, useState } from 'react'
import {
  ImageOff,
  ArrowUpRight,
  Send,
  Check,
  Clock3,
  Inbox,
  Mail,
  MessageSquare,
  MessagesSquare,
  Search,
  UserPlus,
  Users,
} from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@project/blocks/ui/avatar'
import { CompanyIn, CompanyLink, type Contact } from '@/components/CompanySheet'
import { AssistantNotice } from '@/components/AssistantNotice'
import { focused, useLanding } from '@/lib/landing'
import { useAutomationRefusal } from '@/lib/provider'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Textarea } from '@project/blocks/ui/textarea'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { SaveState } from '@/components/settings/SaveState'
import { byField, useAutosave, useTyped } from '@/lib/autosave'
import { asI18n, m } from '@/i18n/messages'
import { ApprovedLink } from '@/components/editor/ApprovedIn'
import { RequirementResponses } from '@/components/editor/RequirementResponses'
import { useViewOpen } from '@/lib/views'
const nothing = () => {}
export function Outreach() {
  const { job } = useJob()
  return job ? <Board job={job} key={job.id} /> : null
}
type Person = { id: string; name: string; photo?: string }
function Profile({
  person,
  compact = false,
  inline = false,
}: {
  person: Person
  compact?: boolean
  inline?: boolean
}) {
  const { name, id } = person
  // Each read signs a new link to the same file. The one in use stays, so the picture never blinks.
  const [photo, showPhoto] = useState(person.photo)
  if (photo?.split('?')[0] !== person.photo?.split('?')[0]) showPhoto(person.photo)
  const initials = name
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
  if (!/^https:\/\/(?:[a-z]+\.)?linkedin\.com\/in\//i.test(id)) return <span>{asI18n(name)}</span>
  return (
    <Button
      asChild
      variant="link"
      size={inline ? 'inline' : 'cell'}
      className="pointer-events-auto relative max-w-full"
    >
      <a href={id} target="_blank" rel="noreferrer" aria-label={m.out__profile({ name })}>
        {!inline && (
          <Avatar size={compact ? 'sm' : 'lg'}>
            {photo && <AvatarImage src={photo} alt="" />}
            <AvatarFallback>{asI18n(initials)}</AvatarFallback>
          </Avatar>
        )}
        <span className="whitespace-normal wrap-anywhere">{asI18n(name)}</span>
        {!inline && <ArrowUpRight className="size-3" />}
      </a>
    </Button>
  )
}
function Context({ person }: { person: { context?: string; mutualProfiles?: Person[] } }) {
  const text = person.context
  if (!text) return null
  const mutual = person.mutualProfiles?.find((p) => text.startsWith(p.name + ' ·'))
  const detail = mutual ? text.slice(mutual.name.length) : text
  return (
    <p className="text-xs font-medium">
      {mutual ? (
        <>
          <Profile person={mutual} inline />
          {asI18n(detail)}
        </>
      ) : (
        asI18n(text)
      )}
    </p>
  )
}
/** The title of a contact, with the company they work at as its link. */
function Role({
  lead: { role, company, companyId, relation, source },
  job,
  size,
}: {
  lead: Contact
  job: Job
  size: 'words' | 'words-xs'
}) {
  const at = company ? role.indexOf(company) : -1
  // Their profile text can name it where the title does not.
  const [before, after] =
    at < 0 ? [role + ' · ', ''] : [role.slice(0, at), role.slice(at + company!.length)]
  if (!company || (at < 0 && !companyId)) return asI18n(role)
  const within = { employer: job.company, relation, source }
  return (
    <>
      {asI18n(before)}
      <CompanyLink
        name={company}
        {...(companyId ? { of: { companyId, name: company, within } } : { jobId: job.id })}
        beside="left"
        size={size}
      />
      {asI18n(after)}
    </>
  )
}
type View = Awaited<ReturnType<typeof desktop.post<'/editor/outreach'>>>
/** Why the person changed a message, in one line that they may leave empty. It saves by itself. */
function Reason({ jobId, id, view }: { jobId: string; id: string; view: View }) {
  const field = useId()
  const kept = (of: View) => of.leads.find((each) => each.id === id)?.reason ?? ''
  const { now, change, ...saving } = useAutosave<{ reason: string }, View>({
    name: 'outreach-reason:' + jobId + ':' + id,
    queryKey: ['outreach', jobId],
    view,
    read: () => desktop.post('/editor/outreach', { jobId, action: 'read' }),
    saved: (of) => ({ reason: kept(of) }),
    merge: byField,
    send: ({ reason }) => desktop.post('/editor/outreach', { jobId, action: 'reason', id, reason }),
  })
  const typed = useTyped<'reason'>('outreach-reason-text:' + jobId + ':' + id, (_field, text) => {
    change(() => ({ reason: text.trim() }))
    return undefined
  })
  const text = typed.text('reason', now?.reason ?? '')
  return (
    <div className="space-y-1">
      <Label htmlFor={field}>{m.out__reason()}</Label>
      <Input
        id={field}
        maxLength={500}
        value={text}
        aria-describedby={field + '-note'}
        onChange={(event) => typed.type('reason', event.target.value)}
        onBlur={() => typed.leave('reason')}
      />
      <p id={field + '-note'} className="text-xs text-muted-foreground">
        {m.out__reasonNote()}
      </p>
      {(text || saving.pending || saving.error) && <SaveState {...saving} saved />}
    </div>
  )
}
function Board({ job }: { job: Job }) {
  const client = useQueryClient()
  const jobId = job.id,
    queryKey = ['outreach', jobId]
  const refusal = useAutomationRefusal()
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
    mutationFn: (action: 'edit' | 'find' | 'cancel' | 'approve' | 'photo' | 'wentOut' | 'didNot') =>
      desktop.post('/editor/outreach', {
        jobId,
        action,
        ...(action === 'find'
          ? {}
          : {
              id: lead?.id,
              revision: lead?.revision,
              text: edit ?? lead?.text,
            }),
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
  const [approved, showApproved] = useViewOpen('outreach:approved', false)
  const approvedId = useId()
  const approvedButton = useRef<HTMLButtonElement>(null)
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

  // A link from the Needs-you list names one lead. Land on it once the leads are read.
  const target = focused(useSearch({ from: '/app/outreach' }).focus, 'lead')
  const found = leads.findIndex((l) => l.id === target)
  const state = leads[found]?.state
  const landing = useLanding(
    target,
    query.data &&
      (state === 'blocked' ||
        state === 'uncertain' ||
        state === 'replied' ||
        (state === 'draft' && isSubmitted(job))),
    () => found >= 0 && pick(found),
  )

  const today = query.data?.today
  const atLimit = (l: { connection: string }) => {
    const kind = today?.[l.connection === 'none' ? 'invitations' : 'messages']
    return !!kind && kind.sent >= kind.cap
  }
  const waiting = leads.filter((l) => l.state === 'queued')
  const count = waiting.length
  const held = count > 0 && waiting.every(atLimit)
  const queued = lead?.state === 'queued'
  const sent = lead?.state === 'sent' || lead?.state === 'replied'
  const invite = sent
    ? (lead?.invite ?? lead?.connection !== 'connected')
    : lead?.connection !== 'connected'
  const text = edit ?? lead?.text ?? ''
  const limit = invite ? (query.data?.invitationLimit ?? 300) : 6000
  const overLimit = text.length > limit
  const unknown = lead?.state === 'uncertain'
  const locked = lead?.state === 'sending' || unknown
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
      <h1 className="text-xl font-semibold">
        <CompanyIn
          size="words-xl"
          text={(company) => m.out__titleAt({ company })}
          jobId={jobId}
          beside="left"
        />
      </h1>
      <AssistantNotice feature="outreach" />
      {landing.done && (
        <p role="status" className="text-sm text-muted-foreground">
          {m.out__alreadyDone()}
        </p>
      )}
      {(query.isError || isError) && (
        <p role="alert">
          {problem(mutation.error, m.flow__error())}
          {dirty && <Button onClick={() => mutate('edit')}>{m.out__retry()}</Button>}
        </p>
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
        {today && (
          <p className="ms-auto text-sm text-muted-foreground">
            {m.out__today({
              invitations: today.invitations.sent,
              invitationCap: today.invitations.cap,
              messages: today.messages.sent,
              messageCap: today.messages.cap,
            })}
          </p>
        )}
      </Card>
      {approved && (
        <RequirementResponses
          id={approvedId}
          jobId={jobId}
          document="message"
          submitted={false}
          onUsed={nothing}
          onClose={() => {
            showApproved(false)
            approvedButton.current?.focus()
          }}
        />
      )}
      <div className="grid items-start gap-5 md:grid-cols-5">
        <section className="space-y-2 md:col-span-2">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{m.out__potential()}</h2>
            <Button
              ref={approvedButton}
              size="sm"
              variant="outline"
              aria-expanded={approved}
              aria-controls={approved ? approvedId : undefined}
              onClick={() => showApproved(!approved)}
            >
              <MessagesSquare />
              {m.messages__title()}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={dirty || isPending || query.data?.busy || !!refusal}
              onClick={() => mutate('find')}
            >
              <Search />
              {query.data?.busy ? m.out__searching() : m.out__find()}
            </Button>
          </header>
          <p className="text-xs text-muted-foreground">{m.out__findHelp()}</p>
          {query.data?.checked && (
            <p className="text-xs text-muted-foreground">
              {m.out__checked({ date: new Date(query.data.checked).toLocaleString() })}
            </p>
          )}
          {query.data?.error && query.data.error !== 'unsent' && (
            <p role="alert">{query.data.error === 'empty' ? m.out__none() : m.out__failed()}</p>
          )}
          {!lead && (
            <p className="text-sm text-muted-foreground">
              {job.lead && <Profile inline person={{ name: job.lead, id: job.profile }} />}
              {m.out__empty()}
            </p>
          )}
          {leads.map((l, i) => (
            <Card variant="panel" className="relative" key={l.id}>
              <Button
                ref={l.id === target ? landing.ref : undefined}
                variant="ghost"
                size="comment"
                className="absolute inset-0 h-full"
                aria-label={asI18n(l.name)}
                aria-pressed={i === index}
                disabled={dirty || isPending}
                onClick={() => pick(i)}
              />
              <div className="pointer-events-none relative flex flex-col items-start gap-1 text-sm">
                <div className="pointer-events-auto max-w-full">
                  <Profile person={l} />
                </div>
                {/* The rest of the card picks the person, so only the name of the company is a link. */}
                <p className="text-xs text-muted-foreground *:pointer-events-auto">
                  <Role lead={l} job={job} size="words-xs" />
                </p>
                <Context person={l} />
                <span className="flex w-full flex-wrap items-center gap-2 text-xs">
                  {(l.connection === 'connected' ||
                    (l.connection === 'pending' && l.state !== 'sent')) && (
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
                      'ms-auto flex items-center gap-1 rounded px-2 py-1 ' +
                      (l.state === 'replied'
                        ? 'bg-score-high text-score-ink'
                        : l.state === 'queued'
                          ? 'bg-score-fair text-score-ink'
                          : l.state === 'draft'
                            ? 'border border-dashed text-muted-foreground'
                            : 'bg-muted text-foreground')
                    }
                  >
                    {l.state === 'sent' && <Check aria-hidden className="size-3" />}
                    {l.state === 'sent' && l.connection === 'pending'
                      ? m.out__pending()
                      : m[`out__${l.state}`]()}
                  </span>
                </span>
              </div>
              {!!l.mutualProfiles?.length && (
                <div className="relative flex max-h-40 flex-wrap gap-3 overflow-auto border-t pt-1">
                  {l.mutualProfiles.map((person) => (
                    <Profile compact key={person.id} person={person} />
                  ))}
                </div>
              )}
            </Card>
          ))}
        </section>
        {lead && (
          <section className="space-y-3 md:col-span-3">
            <header className="flex min-h-8 flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">
                {sent ? m.out__conversation() : m.flow__draft()}
              </h2>
              <span
                role="status"
                className="ms-auto flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Clock3 className="size-4" />
                {count
                  ? held
                    ? m.out__capped()
                    : seconds
                      ? m.out__queue({ count, seconds })
                      : m.out__dispatch()
                  : m.out__idle()}
              </span>
            </header>
            <Card variant="panel">
              <div className="flex items-center gap-3">
                <div className="me-auto">
                  <h3>
                    <Profile person={lead} />
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    <Role lead={lead} job={job} size="words" />
                  </p>
                  {lead.mailUpdate && <p className="text-sm">{asI18n(lead.mailUpdate)}</p>}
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
              <Context person={lead} />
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
                  {lead.text ? asI18n(lead.text) : m.out__noText()}
                </p>
              ) : (
                <Textarea
                  aria-label={m.flow__message()}
                  rows={11}
                  maxLength={6000}
                  aria-invalid={overLimit}
                  aria-describedby="outreach-length"
                  placeholder={lead.state === 'draft' ? m.messages__writing() : undefined}
                  value={text}
                  disabled={locked || queued || (isPending && !dirty)}
                  onChange={(e) => setEdit(e.target.value)}
                />
              )}
              {!sent && !dirty && lead.from && (
                <p className="text-xs text-muted-foreground">
                  <ApprovedLink approvalId={lead.from.approvalId}>
                    {(lead.from.same ? m.messages__same : m.messages__adapted)({
                      name: lead.from.name,
                    })}
                  </ApprovedLink>
                </p>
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
                    <p
                      id="outreach-length"
                      className={
                        overLimit ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
                      }
                    >
                      {m.out__length({ count: text.length, limit })}
                      {overLimit && m.out__trim({ count: text.length - limit })}
                    </p>
                    {unknown ? (
                      <span className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          disabled={isPending}
                          onClick={() => mutate('wentOut')}
                        >
                          {m.out__wentOut()}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={isPending}
                          onClick={() => mutate('didNot')}
                        >
                          {m.out__didNot()}
                        </Button>
                      </span>
                    ) : queued ? (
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
                          !!refusal ||
                          lead.duplicate ||
                          lead.connection === 'pending' ||
                          (lead.state !== 'draft' && lead.state !== 'blocked') ||
                          !text.trim() ||
                          /\[\[|\]\]/.test(text) ||
                          overLimit
                        }
                        onClick={() => mutate('approve')}
                      >
                        {invite ? <UserPlus /> : <Send />}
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
                            : unknown
                              ? [lead.stopped, m.out__uncertainHelp()].filter(Boolean).join(' ')
                              : atLimit(lead) && !locked
                                ? m.out__capped()
                                : queued
                                  ? m.out__queued()
                                  : lead.state === 'blocked'
                                    ? lead.stopped
                                      ? m.out__stopped({ reason: lead.stopped })
                                      : query.data?.error === 'unsent'
                                        ? m.out__unsent()
                                        : m.out__blockedHelp()
                                    : locked
                                      ? m.out__sending()
                                      : m.out__batch()}
                  </p>
                </>
              )}
              {/* Nothing to explain while the message is the draft as the assistant wrote it. */}
              {query.data &&
                (lead.reason || (text.trim() && text.trim() !== lead.draft?.trim())) && (
                  <Reason key={lead.id} jobId={jobId} id={lead.id} view={query.data} />
                )}
            </Card>
          </section>
        )}
      </div>
    </main>
  )
}
