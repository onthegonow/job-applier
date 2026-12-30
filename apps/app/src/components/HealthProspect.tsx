import { useId, type ReactNode } from 'react'
import { ExternalLink, Trash2, TriangleAlert } from 'lucide-react'
import type { I18nString } from '@pikku/react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@project/blocks/ui/alert-dialog'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Label } from '@project/blocks/ui/label'
import { SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@project/blocks/ui/sheet'
import { Textarea } from '@project/blocks/ui/textarea'
import { CopyButton } from '@/components/editor/BrowserRequest'
import { SaveState } from '@/components/settings/SaveState'
import { asI18n, m } from '@/i18n/messages'
import { byField, unlike, useAutosave, useTyped } from '@/lib/autosave'
import { writeDraft } from '@/lib/draft'
import {
  changeProspect,
  glp1Labels,
  glp1Of,
  kindLabels,
  prospectsKey,
  readProspects,
  stateLabels,
  useDecide,
  useDeleteProspect,
  withProspect,
  type Prospect,
  type Prospects,
  type State,
} from '@/lib/health'
import { whatFailed } from '@/lib/preview'

const glp1Looks = {
  yes: 'score-high',
  likely: 'score-fair',
  none: 'outline',
  unknown: 'outline',
} as const
export function Glp1Badge({ prospect }: { prospect: Prospect }) {
  const status = glp1Of(prospect)
  return <Badge variant={glp1Looks[status]}>{glp1Labels[status]()}</Badge>
}

function host(url: string) {
  try {
    const { protocol, hostname, username } = new URL(url)
    return /^https?:$/.test(protocol) && !username ? hostname.replace(/^www\./, '') : null
  } catch {
    return null
  }
}
/** A link for an address, and plain text for a source that is none, such as “Team page”. */
function Source({ url, label, of }: { url: string | null; label?: I18nString; of: string }) {
  if (!url) return null
  const site = host(url)
  if (!site) return <span className="text-muted-foreground">{asI18n(url)}</span>
  const text = label ?? asI18n(site)
  return (
    <Button asChild size="inline" variant="link">
      <a href={url} target="_blank" rel="noreferrer" aria-label={m.health__linkFor({ text, of })}>
        {text}
        <ExternalLink aria-hidden className="size-3" />
      </a>
    </Button>
  )
}

function Fact({ label, children }: { label: I18nString; children: ReactNode }) {
  return (
    <div className="space-y-1 py-3">
      <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
      <dd className="space-y-1 text-sm leading-6 wrap-anywhere">{children}</dd>
    </div>
  )
}

/** One clinic: what is known of it with its sources, and what the person decides and writes. */
export function HealthProspect({ prospect, onGone }: { prospect: Prospect; onGone: () => void }) {
  const { domain, name, website, linkedin, kind, state } = prospect
  return (
    <SheetContent
      closeLabel={m.health__close()}
      className="sm:max-w-xl"
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        document
          .querySelector<HTMLElement>(`[data-row-id="${CSS.escape(domain)}"] button`)
          ?.focus({ preventScroll: true })
      }}
    >
      <SheetHeader>
        <SheetTitle className="me-8 wrap-anywhere">{asI18n(name)}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <Source url={website} label={asI18n(domain)} of={name} />
          <Source url={linkedin} label={m.health__linkedin()} of={name} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {kind && <Badge variant="outline">{kindLabels[kind]()}</Badge>}
          <Glp1Badge prospect={prospect} />
          <SheetDescription asChild>
            <span role="status">{stateLabels[state]()}</span>
          </SheetDescription>
        </div>
        <Decision prospect={prospect} />
      </SheetHeader>
      <div className="-mt-4 min-h-0 flex-1 space-y-6 overflow-y-auto border-t p-4">
        <Warnings prospect={prospect} />
        <Facts prospect={prospect} />
        <Writing prospect={prospect} />
        <Delete domain={domain} onGone={onGone} />
      </div>
    </SheetContent>
  )
}

function Failed({ error }: { error: unknown }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {whatFailed(error, m.health__saveFailed())}
    </p>
  )
}

/** Keep or skip until a message went out, then close or open again. */
function Decision({ prospect }: { prospect: Prospect }) {
  const { domain, state, doNotContact, contactedAt, repliedAt } = prospect
  const id = useId()
  const act = useDecide(domain)
  const move = (next: State) => !act.isPending && next !== state && act.mutate({ state: next })
  const closed = state === 'closed'
  const before: State = repliedAt ? 'talking' : 'contacted'
  return (
    <div className="space-y-2 pt-1">
      <div className="flex flex-wrap items-center gap-2">
        {contactedAt ? (
          <Button
            size="sm"
            variant="outline"
            aria-pressed={closed}
            onClick={() => move(closed ? before : 'closed')}
          >
            {closed ? m.health__reopen() : m.health__closeClinic()}
          </Button>
        ) : (
          (
            [
              ['kept', m.health__keep()],
              ['skipped', m.health__skip()],
            ] as const
          ).map(([next, label]) => (
            <Button
              key={next}
              size="sm"
              variant={state === next ? 'default' : 'outline'}
              aria-pressed={state === next}
              onClick={() => move(next)}
            >
              {label}
            </Button>
          ))
        )}
        <Label htmlFor={id} className="ms-auto">
          <Checkbox
            id={id}
            checked={doNotContact}
            onCheckedChange={(next) =>
              !act.isPending && act.mutate({ doNotContact: next === true })
            }
          />
          {m.health__doNotContact()}
        </Label>
      </div>
      {act.isError && <Failed error={act.error} />}
    </div>
  )
}

function Warnings({ prospect: { known, homeopathy, name } }: { prospect: Prospect }) {
  const warnings = [
    known &&
      (known.outreach
        ? m.health__knownOutreach({ company: known.company })
        : m.health__known({ company: known.company })),
    homeopathy.status === 'found' && m.health__homeopathyFound(),
    homeopathy.status === 'hold' && m.health__homeopathyHold(),
    homeopathy.status === 'unchecked' && m.health__homeopathyUnchecked(),
  ].filter((text) => text !== false && text !== null)
  if (!warnings.length) return null
  return (
    <ul
      aria-label={m.health__warnings({ name })}
      className="space-y-2 rounded-lg bg-score-low p-3 text-sm text-score-ink"
    >
      {warnings.map((text) => (
        <li key={text} className="flex gap-2">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {text}
        </li>
      ))}
    </ul>
  )
}

const homeopathyLabels = {
  clear: m.health__homeopathy_clear,
  hold: m.health__homeopathy_hold,
  found: m.health__homeopathy_found,
  unchecked: m.health__homeopathy_unchecked,
}
function Facts({ prospect }: { prospect: Prospect }) {
  const { glp1, homeopathy, sign, people, jobs, checkedAt } = prospect
  const source = m.health__source()
  const plain = [
    [m.health__why(), prospect.why],
    [m.health__concerns(), prospect.concerns],
  ] as const
  const place = [
    [m.health__city(), prospect.city],
    [m.health__sites(), prospect.sites],
    [m.health__address(), prospect.address],
    [m.health__email(), prospect.businessEmail],
  ] as const
  const show = ([label, value]: readonly [I18nString, string | null]) =>
    value && (
      <Fact key={label} label={label}>
        <p className="whitespace-pre-line">{asI18n(value)}</p>
      </Fact>
    )
  return (
    <div className="space-y-2">
      <dl className="divide-y border-y">
        {plain.map(show)}
        <Fact label={m.health__glp1()}>
          <p>{glp1.evidence ? asI18n(glp1.evidence) : glp1Labels[glp1Of(prospect)]()}</p>
          <Source url={glp1.url} label={source} of={m.health__glp1()} />
        </Fact>
        <Fact label={m.health__homeopathy()}>
          <p>{homeopathyLabels[homeopathy.status]()}</p>
          <Source url={homeopathy.url} label={source} of={m.health__homeopathy()} />
        </Fact>
        {sign.text && (
          <Fact label={m.health__sign()}>
            <p>{asI18n(sign.text)}</p>
            {sign.date && <p className="text-muted-foreground">{asI18n(sign.date)}</p>}
            <Source url={sign.url} label={source} of={m.health__sign()} />
          </Fact>
        )}
        {people.length > 0 && (
          <Fact label={m.health__people()}>
            <ul className="space-y-2">
              {people.map(({ name, role, linkedin, source: from }) => (
                <li key={name + role}>
                  <p>
                    <span className="font-medium">{asI18n(name)}</span>
                    {role && <span className="block text-muted-foreground">{asI18n(role)}</span>}
                  </p>
                  <p className="flex flex-wrap gap-x-3">
                    <Source url={linkedin} label={m.health__linkedin()} of={name} />
                    <Source url={from} label={source} of={name} />
                  </p>
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {jobs.length > 0 && (
          <Fact label={m.health__jobs()}>
            <ul className="space-y-1">
              {jobs.map(({ title, url, posted }) => (
                <li key={title + url}>
                  {url && host(url) ? (
                    <Source url={url} label={asI18n(title)} of={prospect.name} />
                  ) : (
                    asI18n(title)
                  )}
                  {posted && (
                    <span className="block text-muted-foreground">
                      {m.health__posted({ date: posted })}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {place.map(show)}
      </dl>
      {checkedAt && (
        <p className="text-xs text-muted-foreground">{m.health__checked({ date: checkedAt })}</p>
      )}
    </div>
  )
}

type Texts = { draft: string; notes: string }
const savedName = (domain: string) => 'health:' + domain
const typedName = (domain: string) => 'health-text:' + domain
const day = (ms: number | null) =>
  ms === null ? null : new Date(ms).toLocaleDateString([], { dateStyle: 'medium' })

/** The message and the notes, which save themselves, and what the person says became of it. */
function Writing({ prospect }: { prospect: Prospect }) {
  const { domain, state, doNotContact, contactedAt, repliedAt } = prospect
  const id = useId()
  const act = useDecide(domain)
  const find = ({ prospects }: Prospects) => prospects.find((each) => each.domain === domain)
  const saved = (view: Prospects): Texts => {
    const { draft, notes } = find(view) ?? prospect
    return { draft, notes }
  }
  const { now, change, ...saving } = useAutosave<Texts, Prospects>({
    name: savedName(domain),
    queryKey: prospectsKey,
    view: { prospects: [prospect] },
    read: readProspects,
    saved,
    merge: byField,
    // Only the text that was changed: a draft counts as the person's own from its first save.
    send: async (texts, view) =>
      withProspect(view, await changeProspect({ domain, ...unlike(texts, saved(view)) })),
  })
  const typed = useTyped<keyof Texts>(typedName(domain), (field, text) => {
    change((before) => ({ ...before, [field]: text }))
    return undefined
  })
  const field = (key: keyof Texts) => ({
    id: id + key,
    maxLength: 10_000,
    value: typed.text(key, now?.[key] ?? ''),
    onChange: ({ currentTarget }: { currentTarget: { value: string } }) =>
      typed.type(key, currentTarget.value),
    onBlur: () => typed.leave(key),
  })
  const draft = field('draft')
  const settled = state === 'closed' || state === 'skipped'
  const steps = [
    {
      key: 'sent',
      label: m.health__sent(),
      on: day(contactedAt),
      able: !settled && state !== 'talking' && (!!contactedAt || !doNotContact),
      to: contactedAt ? 'kept' : 'contacted',
    },
    {
      key: 'replied',
      label: m.health__replied(),
      on: day(repliedAt),
      able: !settled && !!contactedAt,
      to: repliedAt ? 'contacted' : 'talking',
    },
  ] as const
  return (
    <section aria-label={m.health__writing()} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor={draft.id}>{m.health__draft()}</Label>
        <Textarea {...draft} className="min-h-40" aria-describedby={id + 'hint'} />
        <p id={id + 'hint'} className="text-xs text-muted-foreground">
          {doNotContact ? m.health__draftBlocked() : m.health__draftHint()}
        </p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {draft.value.trim() && !doNotContact && (
            <CopyButton key={draft.value} text={draft.value} label={m.flow__copyMessage()} />
          )}
          {steps.map(({ key, label, on, able, to }) => (
            <Label key={key} htmlFor={id + key}>
              <Checkbox
                id={id + key}
                checked={on !== null}
                disabled={!able}
                onCheckedChange={() => !act.isPending && act.mutate({ state: to })}
              />
              {label}
              {on !== null && (
                <span className="font-normal text-muted-foreground">{asI18n(on)}</span>
              )}
            </Label>
          ))}
        </div>
        {act.isError && <Failed error={act.error} />}
      </div>
      <div className="space-y-2">
        <Label htmlFor={id + 'notes'}>{m.health__notes()}</Label>
        <Textarea {...field('notes')} />
      </div>
      <SaveState {...saving} saved={!!(prospect.draft || prospect.notes)} />
    </section>
  )
}

function Delete({ domain, onGone }: { domain: string; onGone: () => void }) {
  const remove = useDeleteProspect(domain, () => {
    // Unsaved words would otherwise be saved to a clinic that is gone.
    writeDraft(typedName(domain), undefined)
    writeDraft(savedName(domain), undefined)
    onGone()
  })
  return (
    <div className="space-y-2 border-t pt-4">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button size="sm" variant="ghost" aria-disabled={remove.isPending}>
            <Trash2 aria-hidden />
            {m.health__delete()}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.health__deleteTitle()}</AlertDialogTitle>
            <AlertDialogDescription>{m.health__deleteNote()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{m.forms__cancel()}</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>
              {m.health__delete()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {remove.isError && (
        <p role="alert" className="text-sm text-destructive">
          {whatFailed(remove.error, m.health__deleteFailed())}
        </p>
      )}
    </div>
  )
}
