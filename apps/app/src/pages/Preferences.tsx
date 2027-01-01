import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Link,
  linkOptions,
  useCanGoBack,
  useNavigate,
  useRouter,
  useSearch,
} from '@tanstack/react-router'
import { ArrowLeft, X } from 'lucide-react'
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
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@project/blocks/ui/breadcrumb'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@project/blocks/ui/table'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { ApprovedLink } from '@/components/editor/ApprovedIn'
import { SaveState } from '@/components/settings/SaveState'
import { alike, byField, refusal, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { readDraft, useDraft } from '@/lib/draft'
import { trackName } from '@/components/ScoreReasons'
import { focused, reveal, useLanding } from '@/lib/landing'
import { factorNames, useOnboarding } from '@/lib/onboarding'
import { otherRole } from '@/lib/role-stats'
import { jobName, trackerKey, useTracker } from '@/lib/tracker'

const load = () => desktop.post('/editor/rules/list', {})
type Rules = Awaited<ReturnType<typeof load>>
type Rule = Rules['rules'][number]
type Resume = Rules['resumes'][number]
/** What a list of rules is for: one main résumé, one kind of person, or every résumé. */
type About = Pick<Rule, 'resume' | 'personGroup'>
type Problem = Awaited<ReturnType<typeof save>>['problem']
type Draft = Pick<Rule, 'text' | 'kind' | 'section' | 'titleGroup'>

const save = (body: Draft & { resume: Resume | null; ruleId?: string }) =>
  desktop.post('/editor/rules/save', body)
const queryKey = ['resume-rules']

const resumeNames = { us: m.job__us, eu: m.job__eu, 'eu-enterprise': m.job__enterprise }
const kinds = { keep: m.rules__keep, change: m.rules__change, style: m.rules__style }
const sections = {
  any: m.rules__any,
  headline: m.rules__headline,
  summary: m.rules__summary,
  bullet: m.rules__bullet,
}
const groupName = (role: string) => (role === otherRole ? m.stats__other() : asI18n(role))
const states = { suggested: m.rules__suggested, on: m.rules__on, off: m.rules__off }
const origins = {
  learned: m.rules__learned,
  starter: m.rules__starter,
  typed: m.rules__typed,
  peers: m.rules__peers,
  choice: m.rules__scoresLearned,
}
const problems: Record<NonNullable<Problem>, typeof m.rules__problemLength> = {
  length: m.rules__problemLength,
  number: m.rules__problemNumber,
  employer: m.rules__problemEmployer,
  title: m.rules__problemTitle,
  name: m.rules__problemName,
  quote: m.rules__problemQuote,
  full: m.rules__problemFull,
  missing: m.rules__problemMissing,
}

/** Runs one change, then reads the list again. A refusal says why nothing changed. */
function useRuleChange<T>(run: (input: T) => Promise<{ problem?: Problem }>, done?: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: ({ problem }) => {
      if (!problem) done?.()
    },
    onSettled: () =>
      Promise.all(
        // A rule about the scores changes them.
        [queryKey, trackerKey].map((queryKey) => client.invalidateQueries({ queryKey })),
      ),
  })
}
function Refusal({ change }: { change: { data?: { problem?: Problem }; isError: boolean } }) {
  const problem = change.data?.problem
  if (!problem && !change.isError) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      {problem ? problems[problem]() : m.rules__failed()}
    </p>
  )
}

/** The page this one was opened from, as its address says. The Tracker, when it says nothing. */
function useOrigin() {
  const { jobId, fork, review, study } = useSearch({ from: '/app/rules' })
  const { data } = useTracker()
  const tracker = { name: m.nav__tracker(), link: linkOptions({ to: '/app' }) }
  if (jobId === 'main')
    return [
      {
        name: fork ? m.nav__home() : m.branches__mains(),
        link: linkOptions({ to: '/app/resume', search: { jobId, fork } }),
      },
    ]
  const job = data?.jobs.find(({ id }) => id === jobId)
  // A job that is gone would open the résumé of another one.
  if (jobId && (job || !data))
    return [
      tracker,
      {
        name: job ? m.rules__fromJob({ job: jobName(job) }) : m.nav__home(),
        link: linkOptions({ to: '/app/resume', search: { jobId, review } }),
      },
    ]
  if (study)
    return [{ name: m.nav__peers(), link: linkOptions({ to: '/app/peers', search: { study } }) }]
  return [tracker]
}

const typing = 'input, textarea, select, [contenteditable]'
const layers = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox]'

function PageHeader() {
  const origin = useOrigin()
  const parent = origin[origin.length - 1].link
  const router = useRouter()
  const navigate = useNavigate()
  const canGoBack = useCanGoBack()
  const close = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    // Escape belongs to a field, dialog or menu first. One that it just closed has handled it.
    const leave = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing)
        return
      if (event.target instanceof Element && event.target.closest(typing)) return
      if (!document.querySelector(layers)) close.current?.click()
    }
    window.addEventListener('keydown', leave)
    return () => window.removeEventListener('keydown', leave)
  }, [])
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant="outline"
          onClick={() => (canGoBack ? router.history.back() : void navigate(parent))}
        >
          <ArrowLeft aria-hidden />
          {m.rules__back()}
        </Button>
        <Breadcrumb aria-label={m.rules__path()} className="min-w-0 flex-1">
          <BreadcrumbList className="sm:flex-nowrap">
            {origin.map(({ name, link }) => (
              <Fragment key={link.to}>
                <BreadcrumbItem className="max-w-full min-w-0 first:shrink-0">
                  <BreadcrumbLink asChild>
                    <Button asChild size="inline" variant="link" className="min-w-0 shrink">
                      <Link {...link} title={name}>
                        <span className="truncate">{name}</span>
                      </Link>
                    </Button>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
              </Fragment>
            ))}
            <BreadcrumbItem className="shrink-0">
              <BreadcrumbPage>{m.rules__title()}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <Button asChild size="icon-sm" variant="ghost">
          <Link ref={close} {...parent} aria-label={m.job__close()} title={m.job__close()}>
            <X aria-hidden />
          </Link>
        </Button>
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{m.rules__title()}</h1>
    </div>
  )
}

export function Preferences() {
  return (
    <div className="mx-auto max-w-4xl space-y-2 py-6">
      <PageHeader />
      <Settings />
    </div>
  )
}

function Settings() {
  const { data, isError, refetch } = useQuery({ queryKey, queryFn: load })
  const [chosen, choose] = useState<Resume>()
  const target = focused(useSearch({ from: '/app/rules' }).focus, 'rule')
  const wanted = data?.rules.find(({ ruleId }) => ruleId === target)
  const landing = useLanding(target, data && !!wanted)
  const land = (ruleId: string) => (ruleId === target ? landing.ref : undefined)
  const setting = useRuleChange(async (enabled: boolean) => {
    await desktop.post('/editor/rules/settings', { enabled })
    return {}
  })
  if (isError) return <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
  if (!data) return m.job__loading()
  const resume = chosen ?? wanted?.resume ?? data.resumes[0]
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{m.rules__intro()}</p>
        <Label>
          <Checkbox
            checked={setting.isPending ? setting.variables : data.enabled}
            onCheckedChange={(on) => setting.mutate(on === true)}
          />
          {m.rules__enabled()}
        </Label>
        {!data.enabled && <p className="text-sm">{m.rules__paused()}</p>}
        <Refusal change={setting} />
      </div>
      {resume ? (
        <RuleList
          key={resume}
          title={m.rules__resumeTitle()}
          note={m.rules__resumeNote({ limit: data.limit })}
          resume={resume}
          rules={data.rules.filter((rule) => rule.resume === resume)}
          all={data.rules}
          land={land}
          picker={
            <NativeSelect
              size="sm"
              aria-label={m.rules__pick()}
              value={resume}
              onChange={(event) => choose(event.target.value as Resume)}
            >
              {data.resumes.map((id) => (
                <NativeSelectOption key={id} value={id}>
                  {resumeNames[id]()}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          }
        />
      ) : (
        <p className="text-sm">{m.rules__noResume()}</p>
      )}
      {resume && <Counts counts={data.counts.filter((row) => row.resume === resume)} />}
      <RuleList
        title={m.rules__patternTitle()}
        note={m.rules__patternNote({ limit: data.limit })}
        resume={null}
        rules={data.rules.filter((rule) => !rule.resume && !rule.personGroup && !rule.factor)}
        all={data.rules}
        land={land}
      />
      {data.people.length > 0 && <MessageRules data={data} land={land} />}
      <ScoreRules data={data} land={land} />
      <OutreachLimits />
    </div>
  )
}

/** The sentences about the job scores that the person's own choices taught. */
function ScoreRules({ data, land }: { data: Rules; land: Land }) {
  const heading = useId()
  const section = useRef<HTMLElement>(null)
  const rules = data.rules.filter((rule) => rule.factor)
  if (!rules.length) return null
  return (
    <section ref={section} aria-labelledby={heading} className="space-y-3">
      <h2 id={heading} className="text-lg font-semibold">
        {m.rules__scoresTitle()}
      </h2>
      <p className="text-sm text-muted-foreground">{m.rules__scoresNote({ limit: data.limit })}</p>
      <RuleCards
        rules={rules}
        all={data.rules}
        land={land}
        onGone={() => reveal(section.current)}
      />
    </section>
  )
}

/** The rules for messages, by the kind of person they go to. */
function MessageRules({ data, land }: { data: Rules; land: Land }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="space-y-3">
      <h2 id={heading} className="text-lg font-semibold">
        {m.rules__messagesTitle()}
      </h2>
      <p className="text-sm text-muted-foreground">
        {m.rules__messagesNote({ limit: data.limit })}
      </p>
      {data.people.map((personGroup) => (
        <PersonRules
          key={personGroup}
          personGroup={personGroup}
          rules={data.rules.filter((rule) => rule.personGroup === personGroup)}
          all={data.rules}
          land={land}
        />
      ))}
    </section>
  )
}
function PersonRules({
  personGroup,
  ...list
}: {
  personGroup: string
  rules: Rule[]
  all: Rule[]
  land: Land
}) {
  const suggest = useRef<HTMLButtonElement>(null)
  return (
    <div className="space-y-2">
      <h3 className="font-medium first-letter:uppercase">{asI18n(personGroup)}</h3>
      <Suggest ref={suggest} about={{ resume: null, personGroup }} />
      <RuleCards {...list} onGone={() => suggest.current?.focus()} />
    </div>
  )
}

const limitsKey = ['outreach-limits']
type Limits = { invitations?: number; messages?: number }
/** The most LinkedIn sends in one day. A valid number is saved as it is typed. */
function OutreachLimits() {
  const client = useQueryClient()
  const id = useId()
  const { data } = useQuery({
    queryKey: limitsKey,
    queryFn: () => desktop.post('/editor/outreach/limits', {}),
  })
  const change = useMutation({
    mutationFn: (caps: Limits) => desktop.post('/editor/outreach/limits', caps),
    onSuccess: (now) => client.setQueryData(limitsKey, now),
  })
  if (!data) return null
  const fields = [
    ['invitations', m.out__limitInvitations()],
    ['messages', m.out__limitMessages()],
  ] as const
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{m.out__limitsTitle()}</h2>
      <p className="text-sm text-muted-foreground">{m.out__limitsNote()}</p>
      <div className="flex flex-wrap gap-6">
        {fields.map(([name, label]) => (
          <div key={name} className="space-y-1">
            <Label htmlFor={id + name}>{label}</Label>
            <Input
              id={id + name}
              type="number"
              min={0}
              max={100}
              className="w-24"
              defaultValue={data[name].cap}
              onChange={({ target }) => {
                const cap = target.valueAsNumber
                if (Number.isInteger(cap) && cap >= 0 && cap <= 100) change.mutate({ [name]: cap })
              }}
            />
          </div>
        ))}
      </div>
      {change.isError && (
        <p role="alert" className="text-sm text-destructive">
          {m.flow__error()}
        </p>
      )}
    </section>
  )
}

function RuleList({
  title,
  note,
  resume,
  rules,
  all,
  land,
  picker,
}: {
  title: ReturnType<typeof m.rules__title>
  note: ReturnType<typeof m.rules__title>
  resume: Resume | null
  rules: Rule[]
  all: Rule[]
  land: Land
  picker?: React.ReactNode
}) {
  const heading = useId()
  // A new rule that was left half written shows again.
  const [adding, setAdding] = useState(
    () => !!(readDraft(newRuleKey(resume)) as Partial<Draft> | undefined)?.text?.trim(),
  )
  const add = useRef<HTMLButtonElement>(null)
  const close = () => {
    setAdding(false)
    // The button is drawn again after the form goes, so focus follows the next paint.
    requestAnimationFrame(() => add.current?.focus())
  }
  return (
    <section aria-labelledby={heading} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={heading} className="text-lg font-semibold">
          {title}
        </h2>
        {picker}
        {!adding && (
          <Button
            ref={add}
            size="sm"
            variant="outline"
            className="ms-auto"
            onClick={() => setAdding(true)}
          >
            {resume ? m.rules__add() : m.rules__addPattern()}
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{note}</p>
      {resume && <Suggest about={{ resume, personGroup: null }} />}
      {adding && (
        <Card variant="panel">
          <NewRule resume={resume} onClose={close} />
        </Card>
      )}
      {rules.length ? (
        <RuleCards rules={rules} all={all} land={land} onGone={() => add.current?.focus()} />
      ) : (
        <p className="text-sm">{m.rules__empty()}</p>
      )}
    </section>
  )
}

/** Gives the rule that a link names its place to land on. */
type Land = (ruleId: string) => React.Ref<HTMLLIElement> | undefined
type Cards = { rules: Rule[]; all: Rule[]; land: Land; onGone: () => void }
function RuleCards({ rules, all, land, onGone }: Cards) {
  if (!rules.length) return null
  return (
    <ul className="grid gap-2">
      {rules.map((rule) => (
        <li key={rule.ruleId} ref={land(rule.ruleId)}>
          <RuleCard rule={rule} all={all} onGone={onGone} />
        </li>
      ))}
    </ul>
  )
}

const newRuleKey = (resume: Resume | null) => 'new-rule:' + (resume ?? 'all')

const outcomes = ['kept', 'reworded', 'reverted', 'pending'] as const
function Counts({ counts }: { counts: Rules['counts'] }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="space-y-2">
      <h2 id={heading} className="text-lg font-semibold">
        {m.rules__counts()}
      </h2>
      <p className="text-sm text-muted-foreground">{m.rules__countsNote()}</p>
      {counts.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <span className="sr-only">{m.rules__counts()}</span>
              </TableHead>
              <TableHead>{m.rules__jobs()}</TableHead>
              <TableHead>{m.rules__kept()}</TableHead>
              <TableHead>{m.rules__reworded()}</TableHead>
              <TableHead>{m.rules__reverted()}</TableHead>
              <TableHead>{m.rules__pending()}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {[true, false].map((learned) => {
              const row = counts.find((each) => each.learned === learned)
              return (
                <TableRow key={String(learned)}>
                  <TableHead scope="row">
                    {learned ? m.rules__with() : m.rules__without()}
                  </TableHead>
                  <TableCell>{row?.jobs ?? 0}</TableCell>
                  {outcomes.map((outcome) => (
                    <TableCell key={outcome}>{row?.[outcome] ?? 0}</TableCell>
                  ))}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      ) : (
        <p className="text-sm">{m.rules__countsNone()}</p>
      )}
    </section>
  )
}

/** Asks the assistant for rules, once there are enough examples. The app also asks by itself. */
function Suggest({ about, ref }: { about: About; ref?: React.Ref<HTMLButtonElement> }) {
  const client = useQueryClient()
  const key = ['rule-suggestions', about]
  const status = useQuery({
    queryKey: key,
    queryFn: async () => {
      const before = client.getQueryData<{ state: string }>(key)
      const now = await desktop.post('/editor/rules/suggest/status', about)
      if (before?.state === 'running' && now.state !== 'running')
        await client.invalidateQueries({ queryKey })
      return now
    },
    refetchInterval: ({ state }) => (state.data?.state === 'running' ? 4000 : false),
  })
  const start = useMutation({
    mutationFn: () => desktop.post('/editor/rules/suggest', about),
    onSuccess: (now) => client.setQueryData(key, now),
  })
  const { data } = status
  if (!data) return null
  const running = start.isPending || data.state === 'running'
  const idle = !running && data.ready
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        ref={ref}
        size="sm"
        variant="outline"
        aria-disabled={!idle}
        onClick={() => idle && start.mutate()}
      >
        {about.personGroup ? m.rules__suggestMessages() : m.rules__suggest()}
      </Button>
      <span role="status" className="text-sm text-muted-foreground">
        {running
          ? m.rules__suggesting()
          : start.isError || data.state === 'failed'
            ? m.rules__failed()
            : data.state === 'done'
              ? m.rules__suggestedCount({ count: data.suggested, refused: data.refused })
              : (about.personGroup ? m.rules__messagesRecorded : m.rules__recorded)({
                  examples: data.examples,
                  needed: data.needed,
                })}
      </span>
    </div>
  )
}

function RuleFields({
  draft,
  change,
  text,
  whole = false,
}: {
  draft: Draft
  change: (part: Partial<Draft>) => void
  text: React.ComponentProps<'textarea'>
  /** A rule about messages or scores has no section, role or kind to choose. */
  whole?: boolean
}) {
  const roles = (useOnboarding().data?.search?.targets ?? []).map(({ name }) => name)
  // A rule keeps its role type when that is no longer in the job search.
  const groups = new Set([...roles, otherRole, ...(draft.titleGroup ? [draft.titleGroup] : [])])
  return (
    <>
      <Textarea
        autoFocus
        aria-label={m.rules__text()}
        placeholder={m.rules__placeholder()}
        maxLength={400}
        {...text}
      />
      <div hidden={whole} className="flex flex-wrap gap-2">
        <NativeSelect
          size="sm"
          aria-label={m.rules__kind()}
          value={draft.kind}
          onChange={(event) => change({ kind: event.target.value as Rule['kind'] })}
        >
          {Object.entries(kinds).map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label()}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          size="sm"
          aria-label={m.rules__section()}
          value={draft.section}
          onChange={(event) => change({ section: event.target.value as Rule['section'] })}
        >
          {Object.entries(sections).map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label()}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          size="sm"
          aria-label={m.stats__role()}
          value={draft.titleGroup ?? ''}
          onChange={(event) => change({ titleGroup: event.target.value || null })}
        >
          <NativeSelectOption value="">{m.stats__allRoles()}</NativeSelectOption>
          {[...groups].map((role) => (
            <NativeSelectOption key={role} value={role}>
              {groupName(role)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
    </>
  )
}

const emptyRule: Draft = { text: '', kind: 'style', section: 'any', titleGroup: null }
/** A rule that does not exist yet, so it is added by a button. It outlasts a reload until then. */
function NewRule({ resume, onClose }: { resume: Resume | null; onClose: () => void }) {
  const kept = useDraft<Draft>(newRuleKey(resume))
  const draft = { ...emptyRule, ...kept.draft }
  const change = useRuleChange(
    (rule: Draft) => save({ ...rule, resume }),
    () => {
      kept.saved(draft)
      onClose()
    },
  )
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        change.mutate(draft)
      }}
    >
      <RuleFields
        draft={draft}
        change={kept.edit}
        text={{
          value: draft.text,
          onChange: (event) => kept.edit({ text: event.target.value }),
        }}
      />
      <Refusal change={change} />
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={change.isPending || !draft.text.trim()}>
          {m.rules__saveOff()}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => {
            kept.saved(draft)
            onClose()
          }}
        >
          {m.forms__cancel()}
        </Button>
      </div>
    </form>
  )
}

const wordsOf = ({ text, kind, section, titleGroup }: Draft) => ({
  text,
  kind,
  section,
  titleGroup,
})
/** Changes a rule. It stays on or off, as it was. */
function EditRule({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const client = useQueryClient()
  const { ruleId, resume } = rule
  const find = ({ rules }: Rules) => rules.find((each) => each.ruleId === ruleId) ?? rule
  const { now, change, ...saving } = useAutosave<Draft, Rules>({
    name: 'rule:' + ruleId,
    queryKey,
    view: client.getQueryData<Rules>(queryKey),
    read: load,
    saved: (view) => wordsOf(find(view)),
    merge: byField,
    send: async (next, view) => {
      const kept = (draft: Draft): Rules => ({
        ...view,
        rules: view.rules.map((each) => (each.ruleId === ruleId ? { ...each, ...draft } : each)),
      })
      const { problem } = await save({ ...next, resume, ruleId })
      if (!problem) return kept(next)
      // Refused wording stays in its field, and the choices are saved without it.
      const before = wordsOf(find(view))
      const choices = { ...next, text: before.text }
      if (!alike(choices, before) && !(await save({ ...choices, resume, ruleId })).problem)
        client.setQueryData(queryKey, kept(choices))
      throw refusal(problems[problem]())
    },
    onSaved: () => void client.invalidateQueries({ queryKey }),
  })
  // Half a rule could already shape a résumé, so its text waits until the field is left.
  const typed = useTyped<'text'>(
    'rule-text:' + ruleId,
    (_field, text) => {
      if (!text.trim()) return m.targets__needsText()
      change((draft) => ({ ...draft, text: text.trim() }))
    },
    { whole: true },
  )
  const field = useId()
  if (!now) return null
  return (
    <div className="grid gap-3">
      <RuleFields
        draft={now}
        whole={!!rule.personGroup || !!rule.factor}
        change={(part) => change((draft) => ({ ...draft, ...part }))}
        text={{
          value: typed.text('text', now.text),
          onChange: (event) => typed.type('text', event.target.value),
          onBlur: () => typed.leave('text'),
          'aria-invalid': !!typed.problems.text,
          'aria-describedby': typed.problems.text && field,
        }}
      />
      {typed.problems.text && (
        <p id={field} role="alert" className="text-sm text-destructive">
          {typed.problems.text}
        </p>
      )}
      <SaveState {...saving} saved />
      <div>
        <Button size="sm" variant="outline" onClick={onClose}>
          {m.job__close()}
        </Button>
      </div>
    </div>
  )
}

function RuleCard({ rule, all, onGone }: { rule: Rule; all: Rule[]; onGone: () => void }) {
  const { ruleId } = rule
  const textId = useId()
  const [editing, setEditing] = useState(false)
  const edit = useRef<HTMLButtonElement>(null)
  const tracks = useTracker().data?.tracks ?? []
  const on = rule.status === 'on'
  const toggle = useRuleChange((on: boolean) =>
    desktop.post('/editor/rules/switch', { ruleId, on }),
  )
  const confirm = useRuleChange(() => desktop.post('/editor/rules/confirm', { ruleId }))
  const forget = useRuleChange(() => desktop.post('/editor/rules/forget', { ruleId }), onGone)
  // A disabled button would lose the keyboard's place, so busy ones only ignore clicks.
  const busy = toggle.isPending || confirm.isPending || forget.isPending
  if (editing)
    return (
      <Card variant="panel">
        <EditRule
          rule={rule}
          onClose={() => {
            setEditing(false)
            requestAnimationFrame(() => edit.current?.focus())
          }}
        />
      </Card>
    )
  const basis = all.filter((other) => rule.basedOn.includes(other.ruleId))
  return (
    <Card variant="panel">
      <p id={textId} className="font-medium wrap-anywhere">
        {asI18n(rule.text)}
      </p>
      <div className="flex flex-wrap gap-1 text-xs">
        {[
          states[rule.status](),
          ...(rule.factor
            ? [
                factorNames[rule.factor](),
                ...(rule.trackId
                  ? [m.rules__onlyTrack({ track: trackName(tracks, rule.trackId) })]
                  : []),
                origins[rule.origin](),
              ]
            : rule.personGroup
              ? [m.rules__messagesLearned()]
              : [
                  kinds[rule.kind](),
                  sections[rule.section](),
                  ...(rule.titleGroup ? [groupName(rule.titleGroup)] : []),
                  origins[rule.origin](),
                ]),
        ].map((label) => (
          <span key={label} className="rounded bg-muted px-1.5 py-0.5">
            {label}
          </span>
        ))}
      </div>
      <Support rule={rule} />
      {basis.map((other) => (
        <p key={other.ruleId} className="text-xs text-muted-foreground">
          {m.rules__basedOn({ resume: resumeNames[other.resume!](), text: other.text })}
        </p>
      ))}
      {!rule.personGroup && !rule.factor && (
        <p className="text-xs text-muted-foreground">
          {rule.lastUsedMs
            ? m.rules__used({
                date: new Date(rule.lastUsedMs).toLocaleDateString(),
                accepted: rule.accepted,
                decided: rule.decided,
              })
            : m.rules__unused()}
        </p>
      )}
      {rule.effect && (
        <p className="text-xs text-muted-foreground">
          {m.rules__effect({
            count: rule.effect.jobs,
            now: rule.effect.now,
            without: rule.effect.without,
          })}
        </p>
      )}
      {rule.contested && (
        <p className="rounded-md bg-score-fair p-2 text-sm text-score-ink">
          {m.rules__contested()}
        </p>
      )}
      {rule.stale && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-score-fair p-2 text-sm text-score-ink">
          {m.rules__stale()}
          <Button
            size="sm"
            variant="outline"
            aria-disabled={busy}
            aria-describedby={textId}
            onClick={() => !busy && confirm.mutate(undefined)}
          >
            {m.rules__confirm()}
          </Button>
        </div>
      )}
      <Refusal change={toggle} />
      <Refusal change={confirm} />
      <Refusal change={forget} />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={on ? 'outline' : 'default'}
          aria-disabled={busy}
          aria-describedby={textId}
          onClick={() => !busy && toggle.mutate(!on)}
        >
          {on ? m.rules__switchOff() : m.rules__switchOn()}
        </Button>
        {rule.status === 'suggested' && ['learned', 'choice'].includes(rule.origin) && (
          <Button
            size="sm"
            variant="outline"
            aria-disabled={busy}
            aria-describedby={textId}
            onClick={() => {
              if (busy) return
              toggle.mutate(false)
              // This button goes with the answer.
              edit.current?.focus()
            }}
          >
            {m.rules__leaveOff()}
          </Button>
        )}
        <Button
          ref={edit}
          size="sm"
          variant="outline"
          aria-disabled={busy}
          aria-describedby={textId}
          onClick={() => !busy && setEditing(true)}
        >
          {m.rules__edit()}
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button size="sm" variant="ghost" aria-disabled={busy} aria-describedby={textId}>
              {m.rules__forget()}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{m.rules__forgetTitle()}</AlertDialogTitle>
              <AlertDialogDescription>{m.rules__forgetNote()}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{m.forms__cancel()}</AlertDialogCancel>
              <AlertDialogAction onClick={() => forget.mutate(undefined)}>
                {m.rules__forget()}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </Card>
  )
}

/** The applications whose decisions a rule rests on. */
function Support({ rule }: { rule: Rule }) {
  const jobs = useTracker().data?.jobs ?? []
  if (rule.messages.length)
    return (
      <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
        {m.rules__support()}
        {rule.messages.map(({ approvalId, name }) => (
          <ApprovedLink key={approvalId} approvalId={approvalId}>
            {name}
          </ApprovedLink>
        ))}
      </div>
    )
  if (!rule.support.length) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
      {m.rules__support()}
      {rule.support.map(({ jobId, decisions }) => {
        const job = jobs.find((j) => j.id === jobId)
        const name = !jobId ? m.job__masters() : job ? jobName(job) : asI18n(jobId)
        // A starred job can be one without a résumé of its own.
        if (rule.factor) return <span key={jobId}>{name}</span>
        return (
          <Button key={jobId ?? 'main'} asChild size="inline" variant="link">
            <Link to="/app/resume" search={{ jobId: jobId ?? 'main' }}>
              {m.rules__supportJob({ name, count: decisions })}
            </Link>
          </Button>
        )
      })}
    </div>
  )
}
