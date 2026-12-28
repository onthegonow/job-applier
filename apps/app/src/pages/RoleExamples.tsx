import { useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { RotateCw, Search, Sparkles, Trash2 } from 'lucide-react'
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
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { picksToLearn } from '../../../../packages/functions/src/job-applier/peer-study.schemas'
import { AssistantNotice } from '@/components/AssistantNotice'
import { PeerCard } from '@/components/PeerCard'
import { CopyButton } from '@/components/editor/BrowserRequest'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useOnboarding } from '@/lib/onboarding'
import {
  isGone,
  studyLabel,
  studyOf,
  useDecide,
  useDeleteStudy,
  useLearn,
  usePeerStudies,
  usePeerStudy,
  useStartStudy,
  type Detail,
  type Started,
  type Study,
  type Suggestion,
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
const learnProblems: Record<string, typeof m.peers__learnFailed> = {
  too_few_picks: m.peers__learnTooFew,
  nothing_to_compare: m.peers__learnNothing,
  signed_out: m.peers__learnSignedOut,
  quota: m.peers__learnQuota,
}

export function RoleExamples() {
  const { study: wanted, role } = useSearch({ from: '/app/peers' })
  const navigate = useNavigate()
  const { data, isError, refetch } = usePeerStudies()
  const start = useRef<HTMLButtonElement>(null)
  // A link names a study or a role. Without either, the newest study is open.
  const shown = wanted ?? (role ? studyOf(data?.studies, role) : data?.studies[0])?.id
  const open = (study: string) => void navigate({ to: '/app/peers', search: { study } })
  return (
    <div className="mx-auto max-w-6xl space-y-6 py-5">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{m.peers__title()}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{m.peers__intro()}</p>
      </div>
      <AssistantNotice feature="peers" />
      <div className="grid items-start gap-6 lg:grid-cols-4">
        <div className="space-y-6">
          <StartForm key={role} role={role} button={start} onStarted={open} />
          <section aria-labelledby="peer-studies" className="space-y-2">
            <h2 id="peer-studies" className="text-lg font-semibold">
              {m.peers__listTitle()}
            </h2>
            {!data ? (
              isError ? (
                <Failed text={m.peers__listFailed()} retry={() => void refetch()} />
              ) : (
                <p role="status">{m.job__loading()}</p>
              )
            ) : data.studies.length ? (
              <ul className="grid gap-1">
                {data.studies.map((study) => (
                  <li key={study.id}>
                    <StudyLink study={study} current={study.id === shown} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm">{m.peers__listEmpty()}</p>
            )}
          </section>
        </div>
        {shown && (
          <OpenStudy
            key={shown}
            studyId={shown}
            onStarted={open}
            onGone={() => {
              void navigate({ to: '/app/peers', search: {} })
              // The dialog's button goes away with the study.
              requestAnimationFrame(() => start.current?.focus())
            }}
          />
        )}
      </div>
    </div>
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
            up: counts.up,
            down: counts.down,
          })}
        </span>
      </Link>
    </Button>
  )
}

const other = ''
function StartForm({
  role: linked,
  button,
  onStarted,
}: {
  role?: string
  button: React.Ref<HTMLButtonElement>
  onStarted: (studyId: string) => void
}) {
  const id = useId()
  const onboarding = useOnboarding()
  const saved = onboarding.data?.search?.roles ?? []
  const refusal = useAutomationRefusal()
  const start = useStartStudy()
  const [picked, pick] = useState<string>()
  const [typed, type] = useState<string>()
  // A role from a link may no longer be in the job search. It is then filled in as text.
  const choice =
    picked ?? (linked ? (saved.includes(linked) ? linked : other) : (saved[0] ?? other))
  const own = typed ?? linked ?? ''
  const role = (choice || own).trim()
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 id={id} className="text-lg font-semibold">
        {m.peers__startTitle()}
      </h2>
      {onboarding.isPending ? (
        <p role="status">{m.job__loading()}</p>
      ) : (
        <form
          className="space-y-3"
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
            <div className="space-y-1">
              <Label htmlFor={id + 'role'}>{m.peers__startRole()}</Label>
              <NativeSelect
                id={id + 'role'}
                value={choice}
                onChange={(event) => pick(event.target.value)}
              >
                {saved.map((each) => (
                  <NativeSelectOption key={each} value={each}>
                    {asI18n(each)}
                  </NativeSelectOption>
                ))}
                <NativeSelectOption value={other}>{m.peers__startOther()}</NativeSelectOption>
              </NativeSelect>
            </div>
          )}
          {choice === other && (
            <div className="space-y-1">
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
          <Button ref={button} type="submit" size="sm" disabled={!role || refusal}>
            <Search aria-hidden />
            {m.peers__start()}
          </Button>
          <p className="text-xs text-muted-foreground">{m.peers__startNote()}</p>
          {start.isError && (
            <p role="alert" className="text-sm text-destructive">
              {problem(start.error, m.peers__startFailed())}
            </p>
          )}
        </form>
      )}
    </section>
  )
}

function OpenStudy({
  studyId,
  onStarted,
  onGone,
}: {
  studyId: string
  onStarted: (studyId: string) => void
  onGone: () => void
}) {
  const { data, error, refetch } = usePeerStudy(studyId)
  const gone = isGone(error)
  return (
    <div className="min-w-0 space-y-6 lg:col-span-3">
      {gone ? (
        <p role="status">{m.peers__studyMissing()}</p>
      ) : data ? (
        <>
          <StudyHeader study={data.study} onStarted={onStarted} onGone={onGone} />
          <Examples detail={data} />
          {data.study.counts.read > 0 && <Learning detail={data} />}
        </>
      ) : error ? (
        <Failed text={m.peers__studyFailed()} retry={() => void refetch()} />
      ) : (
        <p role="status">{m.job__loading()}</p>
      )}
    </div>
  )
}

function StudyHeader({
  study,
  onStarted,
  onGone,
}: {
  study: Study
  onStarted: (studyId: string) => void
  onGone: () => void
}) {
  const { id, role, state, counts, industries } = study
  const refusal = useAutomationRefusal()
  const again = useStartStudy()
  const remove = useDeleteStudy(id, onGone)
  const stopped = state === 'needs_person' || state === 'failed'
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto text-xl font-semibold wrap-anywhere">{asI18n(role)}</h2>
        {state !== 'finding' && state !== 'reading' && (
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
        <p role="alert" className="text-sm text-destructive">
          {remove.isError ? m.peers__deleteFailed() : problem(again.error, m.peers__startFailed())}
        </p>
      )}
      <div role="status" className="text-sm">
        {state === 'finding' && m.peers__finding()}
        {state === 'reading' && m.peers__reading({ read: counts.read, total: counts.found })}
        {stopped && (
          <Card variant="panel">
            <h3 className="font-semibold">
              {state === 'failed' ? m.peers__failedTitle() : m.peers__needsTitle()}
            </h3>
            <p>{(problems[study.problem ?? ''] ?? m.peers__problem_other)()}</p>
            {state === 'needs_person' && (
              <p className="text-muted-foreground">{m.peers__needsNote()}</p>
            )}
            {study.problem === 'assistant' && <SettingsLink studyId={id} />}
          </Card>
        )}
      </div>
    </header>
  )
}

function SettingsLink({ studyId }: { studyId: string }) {
  return (
    <Button asChild size="sm" variant="outline" className="self-start">
      <Link to="/app/peers" search={{ study: studyId, focus: 'assistant' }}>
        {m.peers__settings()}
      </Link>
    </Button>
  )
}

function Examples({ detail: { study, profiles } }: { detail: Detail }) {
  if (!profiles.length)
    return study.state === 'ready' ? <p className="text-sm">{m.peers__examplesNone()}</p> : null
  return (
    <section aria-labelledby="peer-examples" className="space-y-3">
      <h3 id="peer-examples" className="text-lg font-semibold">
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
  ['profile', m.peers__wholeProfile],
  ['headline', m.peers__headline],
  ['about', m.peers__about],
  ['experience', m.peers__experience],
  ['skills', m.peers__skills],
]
const ruleSections = {
  any: m.rules__any,
  headline: m.rules__headline,
  summary: m.rules__summary,
  bullet: m.rules__bullet,
}

function Learning({ detail: { study, profiles, suggestions, ownProfile } }: { detail: Detail }) {
  const refusal = useAutomationRefusal()
  const learn = useLearn(study.id)
  const picks = profiles.filter((each) => each.vote === 1 && each.readState === 'read').length
  const running = learn.isPending || study.learnState === 'running'
  const more = picksToLearn - picks
  const done = study.learnState === 'done'
  const forLinkedIn = suggestions.filter((each) => each.target === 'linkedin')
  const forResume = suggestions.filter((each) => each.target === 'resume')
  return (
    <section aria-labelledby="peer-learning" className="space-y-4">
      <div className="space-y-2">
        <h3 id="peer-learning" className="text-lg font-semibold">
          {m.peers__learnTitle()}
        </h3>
        <p className="text-sm text-muted-foreground">{m.peers__learnNote()}</p>
        <div className="flex flex-wrap items-center gap-2">
          {study.canLearn && (
            <Button
              size="sm"
              disabled={refusal}
              aria-disabled={running}
              onClick={() => !running && learn.mutate()}
            >
              <Sparkles aria-hidden />
              {done ? m.peers__learnAgain() : m.peers__learn()}
            </Button>
          )}
          <span role="status" className="text-sm text-muted-foreground">
            {running ? m.peers__learning() : more > 0 && m.peers__learnMore({ count: more })}
          </span>
        </div>
        {!running && (learn.isError || study.learnState === 'failed') && (
          <p role="alert" className="text-sm text-destructive">
            {learn.isError
              ? problem(learn.error, m.peers__learnFailed())
              : (learnProblems[study.problem ?? ''] ?? m.peers__learnFailed)()}
          </p>
        )}
        {done && !running && (
          <>
            {!ownProfile && <p className="text-sm">{m.peers__ownMissing()}</p>}
            {!suggestions.length && <p className="text-sm">{m.peers__suggestionsNone()}</p>}
          </>
        )}
      </div>
      {forLinkedIn.length > 0 && (
        <section aria-labelledby="peer-linkedin" className="space-y-3">
          <h4 id="peer-linkedin" className="font-semibold">
            {m.peers__linkedin()}
          </h4>
          <p className="text-sm text-muted-foreground">{m.peers__linkedinNote()}</p>
          {linkedInSections.map(([section, label]) => {
            // A disagreement between the person's own texts comes before what the picks show.
            const items = forLinkedIn
              .filter((each) => each.section === section)
              .sort((a, b) => Number(b.support === 0) - Number(a.support === 0))
            if (!items.length) return null
            return (
              <div key={section} className="space-y-2">
                <h5 className="text-sm font-medium">{label()}</h5>
                <ul className="grid gap-2">
                  {items.map((each) => (
                    <li key={each.id}>
                      <LinkedInCard studyId={study.id} suggestion={each} picks={picks} />
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </section>
      )}
      {(forResume.length > 0 || (done && (suggestions.length > 0 || study.refusedRules > 0))) && (
        <section aria-labelledby="peer-rules" className="space-y-2">
          <h4 id="peer-rules" className="font-semibold">
            {m.peers__rules()}
          </h4>
          {forResume.length ? (
            <>
              <p className="text-sm text-muted-foreground">{m.peers__rulesNote()}</p>
              <ul className="grid gap-2">
                {forResume.map((each) => (
                  <li key={each.id}>
                    <Card variant="panel">
                      <p className="text-sm wrap-anywhere">{asI18n(each.text)}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="secondary">{ruleSections[each.section]()}</Badge>
                        <Support suggestion={each} picks={picks} />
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
            <p className="text-sm text-muted-foreground">
              {m.peers__refused({ count: study.refusedRules })}
            </p>
          )}
          {forResume.length > 0 && (
            <Button asChild size="sm" variant="outline">
              <Link to="/app/rules">{m.peers__rulesOpen()}</Link>
            </Button>
          )}
        </section>
      )}
    </section>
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

/** Votes can change after the picks were learned from, so the total is never below the count. */
function Support({ suggestion, picks }: { suggestion: Suggestion; picks: number }) {
  const { support } = suggestion
  return (
    <span className="text-xs text-muted-foreground">
      {support
        ? m.peers__support({ count: support, total: Math.max(picks, support) })
        : m.peers__disagree()}
    </span>
  )
}

function LinkedInCard({
  studyId,
  suggestion,
  picks,
}: {
  studyId: string
  suggestion: Extract<Suggestion, { target: 'linkedin' }>
  picks: number
}) {
  const textId = useId()
  const decide = useDecide(studyId)
  const { id, state, text, wording } = suggestion
  return (
    <Card variant="panel">
      <p id={textId} className="text-sm wrap-anywhere">
        {asI18n(text)}
      </p>
      <Support suggestion={suggestion} picks={picks} />
      {wording && (
        <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
          <p className="text-xs text-muted-foreground">{m.peers__proposed()}</p>
          <p className="whitespace-pre-wrap wrap-anywhere">{asI18n(wording)}</p>
        </div>
      )}
      <div role="group" aria-labelledby={textId} className="flex flex-wrap gap-2">
        {wording && <CopyButton text={wording} label={m.peers__copy()} />}
        {(
          [
            ['done', m.peers__done()],
            ['dismissed', m.peers__dismiss()],
          ] as const
        ).map(([value, label]) => (
          // Pressing the chosen one again opens the suggestion again.
          <Button
            key={value}
            size="sm"
            variant={state === value ? 'default' : 'ghost'}
            aria-pressed={state === value}
            aria-disabled={decide.isPending}
            onClick={() =>
              !decide.isPending &&
              decide.mutate({ id, state: state === value ? 'suggested' : value })
            }
          >
            {label}
          </Button>
        ))}
      </div>
      {decide.isError && (
        <p role="alert" className="text-sm text-destructive">
          {m.peers__suggestionFailed()}
        </p>
      )}
    </Card>
  )
}
