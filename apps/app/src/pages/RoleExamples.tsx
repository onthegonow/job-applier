import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { LoaderCircle, RotateCw, Search, Sparkles, Trash2, type LucideIcon } from 'lucide-react'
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
import { Card } from '@project/blocks/ui/card'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { RadioGroup, RadioGroupItem } from '@project/blocks/ui/radio-group'
import {
  isAnswered,
  picksToLearn,
} from '../../../../packages/functions/src/job-applier/peer-study.schemas'
import { AssistantNotice } from '@/components/AssistantNotice'
import { PeerCard } from '@/components/PeerCard'
import { ProfileSuggestion } from '@/components/ProfileSuggestion'
import { Section } from '@/components/settings/Section'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useOnboarding } from '@/lib/onboarding'
import {
  isGone,
  isReading,
  pickOf,
  studyLabel,
  studyOf,
  useDeleteStudy,
  usePeerStudies,
  usePeerStudy,
  useStartStudy,
  useWork,
  type Detail,
  type Started,
  type Study,
} from '@/lib/peers'
import { problem } from '@/lib/preview'
import { useAutomationRefusal } from '@/lib/provider'

const problems: Record<string, typeof m.peers__problem_other> = {
  assistant: m.peers__problem_assistant,
  sign_in: m.peers__problem_sign_in,
  limit: m.peers__problem_limit,
  too_few: m.peers__problem_too_few,
  interrupted: m.peers__problem_interrupted,
}
const textProblems: Record<string, typeof m.peers__learnFailed> = {
  signed_out: m.peers__learnSignedOut,
  quota: m.peers__learnQuota,
}
const learnProblems: typeof textProblems = {
  ...textProblems,
  too_few_picks: m.peers__learnTooFew,
  nothing_to_compare: m.peers__learnNothing,
}

type StepId = 'role' | 'examples' | 'profile'

export function RoleExamples() {
  const { study: wanted, role } = useSearch({ from: '/app/peers' })
  const navigate = useNavigate()
  const { data, isError, refetch } = usePeerStudies()
  // A link names a study or a role. Without either, the newest study is open.
  const shown = wanted ?? (role ? studyOf(data?.studies, role) : data?.studies[0])?.id
  const open = (study: string) => void navigate({ to: '/app/peers', search: { study } })
  return (
    <div className="mx-auto max-w-4xl space-y-5 py-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{m.peers__title()}</h1>
        <p className="text-sm text-muted-foreground">{m.peers__intro()}</p>
      </div>
      <AssistantNotice feature="peers" />
      {data ? (
        <Steps
          key={shown ?? role}
          studyId={shown}
          role={role}
          studies={data.studies}
          onOpen={open}
          onGone={() => void navigate({ to: '/app/peers', search: {} })}
        />
      ) : isError ? (
        <Failed text={m.peers__listFailed()} retry={() => void refetch()} />
      ) : (
        <p role="status">{m.job__loading()}</p>
      )}
    </div>
  )
}

/** The sign of a step that runs, in place of its number. */
const Working = (({ className }: { className?: string }) => (
  <LoaderCircle aria-hidden className={`${className} motion-safe:animate-spin`} />
)) as unknown as LucideIcon

const waits = {
  browser: m.peers__waitBrowser,
  signIn: m.peers__waitSignIn,
  votes: m.peers__waitVotes,
  limit: m.peers__waitLimit,
}

/** What the study does now or waits for, or null. */
function working(
  { state, counts, commentState, learnState }: Study,
  waitsFor?: Detail['waitsFor'],
) {
  const works =
    state === 'finding' ||
    state === 'reading' ||
    commentState === 'running' ||
    learnState === 'running'
  if (works && waitsFor) return waits[waitsFor]()
  if (state === 'finding') return m.peers__finding()
  if (state === 'reading') return m.peers__reading({ read: counts.read, total: counts.found })
  if (commentState === 'running') return m.peers__commenting()
  return learnState === 'running' ? m.peers__learning() : null
}

function Steps({
  studyId,
  role,
  studies,
  onOpen,
  onGone,
}: {
  studyId: string | undefined
  role: string | undefined
  studies: Study[]
  onOpen: (studyId: string) => void
  onGone: () => void
}) {
  const query = usePeerStudy(studyId)
  const detail = query.data
  const missing = isGone(query.error)
  const study = missing ? undefined : (detail?.study ?? studies.find(({ id }) => id === studyId))
  const [chosen, choose] = useState<Partial<Record<StepId, boolean>>>({})
  const forLinkedIn = detail?.suggestions.filter((each) => each.target === 'linkedin') ?? []
  const answered = forLinkedIn.filter(isAnswered).length
  const picks =
    detail?.profiles.filter((each) => pickOf(each) === 1 && each.readState === 'read').length ?? 0

  const read = study?.state === 'ready'
  const stopped = study?.state === 'needs_person' || study?.state === 'failed'
  const compared = !!study && (study.learnState !== 'none' || forLinkedIn.length > 0)
  const commenting = study?.commentState === 'running'
  const finding = !!study && (isReading(study) || commenting)
  const comparing = !finding && study?.learnState === 'running'
  // Until something can be compared, the person still has votes to give.
  const current: StepId = !study
    ? 'role'
    : !finding && (compared || (read && study.canLearn))
      ? 'profile'
      : 'examples'
  const now = study ? working(study, detail?.waitsFor) : null
  const steps = [
    {
      id: 'role' as const,
      title: m.peers__stepRole(),
      result: study ? asI18n(study.role) : m.peers__stepRoleNone(),
      done: !!study,
      running: false,
      content: (
        <>
          {missing && <p role="status">{m.peers__studyMissing()}</p>}
          <StartForm role={role} onStarted={onOpen} />
          <Earlier studies={studies} shown={study?.id} />
        </>
      ),
    },
    {
      id: 'examples' as const,
      title: m.peers__stepExamples(),
      result: !study
        ? m.peers__stepExamplesNone()
        : finding
          ? now
          : stopped
            ? studyLabel(study)
            : m.peers__stepExamplesDone(study.counts),
      done: !!read,
      running: finding,
      content: study ? (
        <>
          <StudyState study={study} now={finding ? now : null} onStarted={onOpen} onGone={onGone} />
          {detail && <Examples detail={detail} />}
        </>
      ) : (
        <p>{m.peers__stepExamplesNone()}</p>
      ),
    },
    {
      id: 'profile' as const,
      title: m.peers__stepProfile(),
      result: comparing
        ? now
        : forLinkedIn.length
          ? m.peers__answered({ count: answered, total: forLinkedIn.length })
          : study?.learnState === 'failed'
            ? m.peers__stateFailed()
            : m.peers__stepProfileNone(),
      done: forLinkedIn.length > 0 && answered === forLinkedIn.length,
      running: comparing,
      content:
        detail && study ? (
          <Learning
            detail={detail}
            now={comparing ? now : null}
            picks={picks}
            answered={answered}
          />
        ) : (
          <p>{m.peers__stepProfileNone()}</p>
        ),
    },
  ]
  return (
    <>
      {/* The one place that says aloud what runs, also while its step is closed. */}
      <p role="status" className="sr-only">
        {now}
      </p>
      {query.isError && !missing && (
        <Failed text={m.peers__studyFailed()} retry={() => void query.refetch()} />
      )}
      <div className="rounded-xl border bg-background py-3 shadow-sm">
        {steps.map(({ id, title, result, done, running, content }, i) => (
          <Section
            key={id}
            title={title}
            result={result}
            step={i + 1}
            last={i === steps.length - 1}
            icon={running ? Working : undefined}
            done={done && !running}
            open={chosen[id] ?? current === id}
            onOpenChange={(to) => choose((all) => ({ ...all, [id]: to }))}
          >
            {content}
          </Section>
        ))}
      </div>
    </>
  )
}

/** The studies of before, each a link that opens it. */
function Earlier({ studies, shown }: { studies: Study[]; shown?: string }) {
  if (!studies.length) return null
  return (
    <section aria-labelledby="peer-studies" className="space-y-2">
      <h3 id="peer-studies" className="font-semibold">
        {m.peers__listTitle()}
      </h3>
      <ul className="grid gap-1">
        {studies.map((study) => (
          <li key={study.id}>
            <StudyLink study={study} current={study.id === shown} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Something runs. It is said aloud once for the page, so this is only for the eye. */
function Busy({ text }: { text: I18nString }) {
  return (
    <p className="flex items-start gap-2">
      <LoaderCircle aria-hidden className="mt-0.5 size-4 shrink-0 motion-safe:animate-spin" />
      {text}
    </p>
  )
}

function Failed({ text, retry }: { text: ReturnType<typeof m.job__retry>; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      {text}
      <Button size="sm" variant="outline" onClick={retry}>
        {m.job__retry()}
      </Button>
    </div>
  )
}

function StudyLink({ study, current }: { study: Study; current: boolean }) {
  const { counts } = study
  return (
    <Button asChild size="comment" variant={current ? 'secondary' : 'ghost'}>
      <Link
        to="/app/peers"
        search={{ study: study.id }}
        aria-current={current ? 'page' : undefined}
      >
        <span className="flex w-full flex-wrap items-center justify-between gap-2">
          {asI18n(study.role)}
          <Badge variant="outline">{studyLabel(study)}</Badge>
        </span>
        <span className="text-xs font-normal text-muted-foreground">
          {m.peers__listCounts({
            date: new Date(study.createdAt).toLocaleDateString(),
            read: counts.read,
            picked: counts.picked,
          })}
        </span>
      </Link>
    </Button>
  )
}

const other = ''
function StartForm({
  role: linked,
  onStarted,
}: {
  role?: string
  onStarted: (studyId: string) => void
}) {
  const id = useId()
  const onboarding = useOnboarding()
  const saved = onboarding.data?.search?.targets.map(({ name }) => name) ?? []
  const refusal = useAutomationRefusal()
  const start = useStartStudy()
  const [picked, pick] = useState<string>()
  const [typed, type] = useState<string>()
  // A role from a link may no longer be in the job search. It is then filled in as text.
  const choice =
    picked ?? (linked ? (saved.includes(linked) ? linked : other) : (saved[0] ?? other))
  const own = typed ?? linked ?? ''
  const role = (choice || own).trim()
  if (onboarding.isPending) return <p role="status">{m.job__loading()}</p>
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!role || start.isPending) return
        start.mutate(
          { role, origin: role === linked ? 'tracker' : 'page' },
          { onSuccess: (result: Started) => onStarted(result.study.id) },
        )
      }}
    >
      {saved.length > 0 && (
        <div className="space-y-3">
          <p id={id}>{m.peers__startRole()}</p>
          <RadioGroup
            aria-labelledby={id}
            value={choice || 'other:'}
            onValueChange={(value) => pick(value === 'other:' ? other : value)}
          >
            {saved.map((each, i) => (
              <div key={each} className="flex items-center gap-3">
                <RadioGroupItem id={id + i} value={each} />
                <Label htmlFor={id + i} className="min-w-0 wrap-anywhere">
                  {asI18n(each)}
                </Label>
                {/* The job search lists what matters most to the person first. */}
                {i === 0 && <Badge>{m.targets__recommended()}</Badge>}
              </div>
            ))}
            <div className="flex items-center gap-3">
              <RadioGroupItem id={id + 'other'} value="other:" />
              <Label htmlFor={id + 'other'}>{m.peers__startOther()}</Label>
            </div>
          </RadioGroup>
        </div>
      )}
      {choice === other && (
        <div className="max-w-sm space-y-1">
          <Label htmlFor={id + 'own'}>{m.peers__startOwn()}</Label>
          <Input
            id={id + 'own'}
            maxLength={100}
            aria-describedby={id + 'hint'}
            value={own}
            onChange={(event) => type(event.target.value)}
          />
          <p id={id + 'hint'} className="text-xs text-muted-foreground">
            {m.peers__startOwnHint()}
          </p>
        </div>
      )}
      <Button type="submit" size="sm" disabled={!role || refusal}>
        <Search aria-hidden />
        {m.peers__start()}
      </Button>
      <p className="text-xs text-muted-foreground">{m.peers__startNote()}</p>
      {start.isError && (
        <p role="alert" className="text-destructive">
          {problem(start.error, m.peers__startFailed())}
        </p>
      )}
    </form>
  )
}

function StudyState({
  study,
  now,
  onStarted,
  onGone,
}: {
  study: Study
  now: I18nString | null
  onStarted: (studyId: string) => void
  onGone: () => void
}) {
  const { id, role, state, industries } = study
  const refusal = useAutomationRefusal()
  const again = useStartStudy()
  const remove = useDeleteStudy(id, onGone)
  const stopped = state === 'needs_person' || state === 'failed'
  return (
    <div className="space-y-3">
      {now && <Busy text={now} />}
      {stopped && (
        <Card variant="panel" role="alert">
          <h3 className="font-semibold">
            {state === 'failed' ? m.peers__failedTitle() : m.peers__needsTitle()}
          </h3>
          <p>{(problems[study.problem ?? ''] ?? m.peers__problem_other)()}</p>
          {state === 'needs_person' && (
            <p className="text-muted-foreground">{m.peers__needsNote()}</p>
          )}
          {study.problem === 'assistant' && <SettingsLink />}
        </Card>
      )}
      {state === 'ready' && <Comments study={study} />}
      <div className="flex flex-wrap items-center gap-2">
        {!isReading(study) && study.commentState !== 'running' && (
          <Button
            size="sm"
            variant={state === 'needs_person' ? 'default' : 'outline'}
            disabled={refusal}
            aria-disabled={again.isPending}
            onClick={() =>
              !again.isPending &&
              again.mutate(
                { role, origin: 'page', ...(industries.length && { industries }) },
                { onSuccess: (result: Started) => onStarted(result.study.id) },
              )
            }
          >
            <RotateCw aria-hidden />
            {state === 'needs_person' ? m.peers__continue() : m.peers__startAgain()}
          </Button>
        )}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button size="sm" variant="ghost" aria-disabled={remove.isPending}>
              <Trash2 aria-hidden />
              {m.peers__delete()}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{m.peers__deleteTitle()}</AlertDialogTitle>
              <AlertDialogDescription>{m.peers__deleteNote()}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{m.forms__cancel()}</AlertDialogCancel>
              <AlertDialogAction onClick={() => remove.mutate()}>
                {m.peers__delete()}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      {(remove.isError || again.isError) && (
        <p role="alert" className="text-destructive">
          {remove.isError ? m.peers__deleteFailed() : problem(again.error, m.peers__startFailed())}
        </p>
      )}
    </div>
  )
}

/** Says when the assistant could not comment, or never did, with the way to have it done. */
function Comments({ study: { id, commentState, commentProblem } }: { study: Study }) {
  const refusal = useAutomationRefusal()
  const ask = useWork(id, '/peers/comment')
  if (commentState === 'done' || commentState === 'running') return null
  const failed = commentState === 'failed'
  return (
    <div className="space-y-2">
      <p role={failed ? 'alert' : undefined} className={failed ? 'text-destructive' : undefined}>
        {failed
          ? (textProblems[commentProblem ?? ''] ?? m.peers__commentsFailed)()
          : m.peers__commentsNone()}
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={refusal}
        aria-disabled={ask.isPending}
        onClick={() => !ask.isPending && ask.mutate()}
      >
        <Sparkles aria-hidden />
        {m.peers__comment()}
      </Button>
      {ask.isError && (
        <p role="alert" className="text-destructive">
          {problem(ask.error, m.peers__commentsFailed())}
        </p>
      )}
    </div>
  )
}

function SettingsLink() {
  return (
    <Button asChild size="sm" variant="outline" className="self-start">
      <Link to="/app/settings" search={{ focus: 'assistant' }}>
        {m.peers__settings()}
      </Link>
    </Button>
  )
}

function Examples({ detail: { study, profiles } }: { detail: Detail }) {
  if (!profiles.length) return study.state === 'ready' ? <p>{m.peers__examplesNone()}</p> : null
  return (
    <section aria-labelledby="peer-examples" className="space-y-3">
      <h3 id="peer-examples" className="font-semibold">
        {m.peers__examples()}
      </h3>
      <ul className="grid gap-3 md:grid-cols-2">
        {profiles.map((profile) => (
          <li key={profile.url} className="min-w-0">
            <PeerCard studyId={study.id} profile={profile} />
          </li>
        ))}
      </ul>
    </section>
  )
}

const linkedInSections: [section: string, label: typeof m.peers__headline][] = [
  ['headline', m.peers__headline],
  ['about', m.peers__about],
  ['experience', m.peers__experience],
  ['skills', m.peers__skills],
  ['profile', m.peers__wholeProfile],
]
const ruleSections = {
  any: m.rules__any,
  headline: m.rules__headline,
  summary: m.rules__summary,
  bullet: m.rules__bullet,
}

function Learning({
  detail: { study, suggestions, ownProfile },
  now,
  picks,
  answered,
}: {
  detail: Detail
  now: I18nString | null
  picks: number
  answered: number
}) {
  const refusal = useAutomationRefusal()
  const learn = useWork(study.id, '/peers/learn')
  const running = learn.isPending || !!now
  const more = picksToLearn - picks
  const done = study.learnState === 'done'
  const forLinkedIn = suggestions.filter((each) => each.target === 'linkedin')
  const forResume = suggestions.filter((each) => each.target === 'resume')
  return (
    <>
      <div className="space-y-3">
        <p className="text-muted-foreground">{m.peers__learnNote()}</p>
        {running && <Busy text={now ?? m.peers__learning()} />}
        <div className="flex flex-wrap items-center gap-3">
          {forLinkedIn.length > 0 && (
            <p className="font-medium">
              {m.peers__answered({ count: answered, total: forLinkedIn.length })}
            </p>
          )}
          {study.canLearn && (
            <Button
              size="sm"
              variant={forLinkedIn.length ? 'outline' : 'default'}
              disabled={refusal}
              aria-disabled={running}
              onClick={() => !running && learn.mutate()}
            >
              <Sparkles aria-hidden />
              {done ? m.peers__learnAgain() : m.peers__learn()}
            </Button>
          )}
          {!running && more > 0 && (
            <span className="text-muted-foreground">{m.peers__learnMore({ count: more })}</span>
          )}
        </div>
        {!running && (learn.isError || study.learnState === 'failed') && (
          <p role="alert" className="text-destructive">
            {learn.isError
              ? problem(learn.error, m.peers__learnFailed())
              : (learnProblems[study.problem ?? ''] ?? m.peers__learnFailed)()}
          </p>
        )}
        {done && !running && (
          <>
            {!ownProfile && <p>{m.peers__ownMissing()}</p>}
            {!suggestions.length && <p>{m.peers__suggestionsNone()}</p>}
          </>
        )}
      </div>
      {linkedInSections.map(([section, label]) => {
        const items = forLinkedIn.filter((each) => each.section === section)
        if (!items.length) return null
        return (
          <section key={section} aria-labelledby={'peer-' + section} className="space-y-3">
            <h3 id={'peer-' + section} className="font-semibold">
              {label()}
            </h3>
            <ul className="grid gap-3">
              {items.map((each) => (
                <li key={each.id} className="min-w-0">
                  <ProfileSuggestion studyId={study.id} suggestion={each} picks={picks} />
                </li>
              ))}
            </ul>
          </section>
        )
      })}
      {(forResume.length > 0 || (done && (suggestions.length > 0 || study.refusedRules > 0))) && (
        <section aria-labelledby="peer-rules" className="space-y-2">
          <h3 id="peer-rules" className="font-semibold">
            {m.peers__rules()}
          </h3>
          {forResume.length ? (
            <>
              <p className="text-muted-foreground">{m.peers__rulesNote()}</p>
              <ul className="grid gap-2">
                {forResume.map((each) => (
                  <li key={each.id}>
                    <Card variant="panel">
                      <p className="wrap-anywhere">{asI18n(each.text)}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="secondary">{ruleSections[each.section]()}</Badge>
                        <span className="text-xs text-muted-foreground">
                          {m.peers__support({
                            count: each.support,
                            total: Math.max(picks, each.support),
                          })}
                        </span>
                      </div>
                    </Card>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <NoPreferences />
          )}
          {study.refusedRules > 0 && (
            <p className="text-muted-foreground">
              {m.peers__refused({ count: study.refusedRules })}
            </p>
          )}
          {forResume.length > 0 && (
            <Button asChild size="sm" variant="outline">
              <Link to="/app/rules" search={{ study: study.id }}>
                {m.peers__rulesOpen()}
              </Link>
            </Button>
          )}
        </section>
      )}
    </>
  )
}

/** Without learning there are no résumé preferences, which says nothing about the picks. */
function NoPreferences() {
  const { data } = useQuery({
    queryKey: ['resume-rules'],
    queryFn: () => desktop.post('/editor/rules/list', {}),
  })
  if (!data) return null
  return <p className="text-sm">{data.enabled ? m.peers__rulesNone() : m.peers__rulesPaused()}</p>
}
