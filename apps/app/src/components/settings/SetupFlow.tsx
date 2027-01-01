import { useNavigate, Link } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { asI18n, m } from '@/i18n/messages'
import { useLanding } from '@/lib/landing'
import {
  rankedFactors,
  useFinish,
  useOnboarding,
  useRanking,
  useResumeBranches,
  useSearchTargets,
  workplaces,
  type Onboarding,
} from '@/lib/onboarding'
import { studyOf, usePeerStudies, useStartStudy, type Started } from '@/lib/peers'
import { problem, whatFailed } from '@/lib/preview'
import { useTracks } from '@/lib/tracks'
import { useAssistants, useAutomationRefusal, type Assistant } from '@/lib/provider'
import { AssistantQuestions } from './AssistantQuestions'
import { AssistantRow } from './AssistantRow'
import { Ranking } from './Ranking'
import { ResumeBranches } from './ResumeBranches'
import { ResumeSetting } from './ResumeSetting'
import { SearchSetting } from './SearchSetting'
import { SearchTargets } from './SearchTargets'
import { Section } from './Section'
import { Tracks } from './Tracks'

/** Offers a study of the first role. It is optional, so it never holds up the setup. */
function RoleExamplesOffer({ role }: { role: string }) {
  const navigate = useNavigate()
  const refusal = useAutomationRefusal()
  const { data } = usePeerStudies()
  const start = useStartStudy()
  const study = studyOf(data?.studies, role)
  return (
    <>
      {!study && <p>{m.peers__onboardNote({ role })}</p>}
      <div className="flex flex-wrap gap-2">
        {study ? (
          <Button asChild size="sm" variant="outline">
            <Link to="/app/peers" search={{ study: study.id }}>
              {m.peers__onboardOpen()}
            </Link>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            aria-disabled={refusal || start.isPending}
            onClick={() =>
              !refusal &&
              !start.isPending &&
              start.mutate(
                { role, origin: 'onboarding' },
                {
                  onSuccess: (result: Started) =>
                    void navigate({ to: '/app/peers', search: { study: result.study.id } }),
                },
              )
            }
          >
            {m.peers__onboardStart()}
          </Button>
        )}
      </div>
      {start.isError && (
        <p role="alert" className="text-destructive">
          {problem(start.error, m.peers__startFailed())}
        </p>
      )}
    </>
  )
}

type Step = {
  id: 'questions' | 'resume' | 'roles' | 'tracks' | 'search' | 'examples' | 'ranking' | 'branches'
  title: I18nString
  result: I18nString | null
  done: boolean
  /** It never holds up the setup, so it is not opened by itself. */
  optional?: boolean
  content: ReactNode
}

function some(all: string[]) {
  const names = all.slice(0, 3).join(', ')
  return all.length > 3 ? m.settings__andMore({ names, count: all.length - 3 }) : asI18n(names)
}

const readings = {
  none: () => m.settings__resumeSaved(),
  ready: () => m.settings__resumeReady(),
  unread: () => m.resume__state_unread(),
  reading: () => m.resume__state_reading(),
  review: () => m.resume__state_review(),
  failed: () => m.resume__state_failed(),
  no_text: () => m.resume__state_no_text(),
}

function searchResult({ search, browser }: Onboarding) {
  if (!search) return m.settings__searchNone()
  const places = search.locations.length ? some(search.locations) : m.settings__anywhere()
  const how = search.workplaces.map((each) => workplaces[each]().toLowerCase()).join(', ')
  return m.settings__searchResult({
    places,
    workplaces: how || m.settings__anyWorkplace(),
    browser:
      browser.use === 'background'
        ? m.settings__browserBackground()
        : browser.use || !browser.browser
          ? m.settings__browserPerson()
          : m.settings__browserNone(),
  })
}

/** Every step with what was chosen in it, in the order in which each one feeds the next. */
function useSteps(
  data: Onboarding | undefined,
  assistant: Assistant | undefined,
  browserFirst: boolean,
): Step[] {
  const targets = useSearchTargets().data
  const tracks = useTracks().data?.tracks ?? []
  const weights = useRanking().data?.weights
  const branches = useResumeBranches().data?.branches
  if (!data) return []
  const { resume, search, browser, priorities, complete } = data
  const roles = (targets?.roles ?? search?.targets ?? []).map(({ name }) => name)
  // The ones that are off are listed here, and nothing else uses them.
  const searched = targets?.roles.find(({ active }) => active)?.name ?? search?.targets[0]?.name
  const industries = targets?.industries.map(({ name }) => name) ?? search?.industries ?? []
  const made = branches?.filter((branch) => branch.resume).length ?? 0
  const connected = !browser.browser || browser.use === 'person' || browser.linkedin === 'signed_in'
  const questions = assistant?.questions
  return [
    ...(questions
      ? [
          {
            id: 'questions' as const,
            title: m.questions__title({ name: assistant.name }),
            result: questions.off ? m.questions__on() : m.questions__off(),
            done: questions.off !== null,
            // Offered once, while somebody sets the app up.
            optional: complete,
            content: <AssistantQuestions {...assistant} />,
          },
        ]
      : []),
    {
      id: 'resume',
      title: m.setup__resume(),
      result: resume
        ? m.settings__resumeResult({ name: resume.file, state: readings[resume.reading]() })
        : m.settings__resumeNone(),
      done: !!resume && ['none', 'ready'].includes(resume.reading),
      content: <ResumeSetting {...data} />,
    },
    {
      id: 'roles',
      title: m.settings__roles(),
      result: roles.length
        ? industries.length
          ? m.settings__rolesResult({ roles: some(roles), industries: some(industries) })
          : some(roles)
        : m.settings__rolesNone(),
      done: roles.length > 0,
      content: <SearchTargets />,
    },
    // Nothing waits for them, so a new person is not asked.
    ...(complete || tracks.length
      ? [
          {
            id: 'tracks' as const,
            title: m.tracks__title(),
            result: tracks.length ? some(tracks.map(({ name }) => name)) : m.tracks__none(),
            done: tracks.length > 0,
            optional: true,
            content: <Tracks />,
          },
        ]
      : []),
    {
      id: 'search',
      title: m.setup__search(),
      result: searchResult(data),
      done: !!search && connected,
      content: <SearchSetting {...data} browserFirst={browserFirst} />,
    },
    {
      id: 'ranking',
      title: m.settings__ranking(),
      result: priorities?.saved
        ? weights
          ? some(rankedFactors(weights))
          : m.settings__rankingSaved()
        : priorities?.skipped
          ? m.settings__rankingSkipped()
          : m.settings__rankingNone(),
      done: !!priorities && (priorities.saved || priorities.skipped),
      content: <Ranking />,
    },
    {
      id: 'branches',
      title: m.settings__branches(),
      result: made ? m.settings__branchesMade({ count: made }) : m.settings__branchesNone(),
      done: made > 0,
      optional: true,
      content: <ResumeBranches />,
    },
    ...(!complete && searched
      ? [
          {
            id: 'examples' as const,
            title: m.settings__examples(),
            result: m.peers__onboardOptional(),
            done: false,
            optional: true,
            content: <RoleExamplesOffer role={searched} />,
          },
        ]
      : []),
  ]
}

/**
 * The one way through the setup: for a new person on the tracker, and for anybody in Settings. A
 * finished step is one line. The first one that is not finished is open.
 */
export function SetupFlow({
  focus,
  finish,
}: {
  /** The section a link leads to. */
  focus?: string
  finish: ReturnType<typeof useFinish>
}) {
  const query = useOnboarding()
  const { data } = query
  const assistants = useAssistants()
  const { active } = assistants.data ?? {}
  const assistant = assistants.data?.assistants.find(({ id }) => id === active)
  const steps = useSteps(data, assistant, focus === 'browser')
  // Kept from the first look: a step the person works in must not close when it is saved.
  const [first, setFirst] = useState<string | null>()
  if (first === undefined && data && !assistants.isPending)
    setFirst(steps.find((step) => !step.done && !step.optional)?.id ?? null)
  const [chosen, choose] = useState<Partial<Record<string, boolean>>>({})
  const set = (id: string, open: boolean) => choose((all) => ({ ...all, [id]: open }))
  // The first step can appear later, once its assistant is chosen. It then opens by itself.
  const [offered, offer] = useState(false)
  if (!offered && first !== undefined && !focus && steps[0]?.id === 'questions') {
    offer(true)
    if (!steps[0].done && !steps[0].optional) set('questions', true)
  }
  // The browser choice is part of the search.
  const target = focus === 'browser' ? 'search' : focus
  const here = target === 'assistant' || steps.some(({ id }) => id === target)
  const { ref } = useLanding(here ? target : undefined, !!data || undefined, () => {
    if (target) set(target, true)
  })
  const toggles = useRef(new Map<string, HTMLButtonElement>())
  const [next, goTo] = useState<string>()
  useEffect(() => {
    if (!next) return
    const toggle = toggles.current.get(next)
    toggle?.focus({ preventScroll: true })
    toggle?.scrollIntoView({ block: 'nearest' })
  }, [next])
  const missing = !data?.resume
    ? m.settings__finishResume()
    : !data.search
      ? m.settings__finishRoles()
      : undefined
  return (
    <div className="rounded-xl border bg-background shadow-sm">
      <AssistantRow ref={target === 'assistant' ? ref : undefined} />
      <div className="border-t py-3">
        {!data && (
          <div className="flex items-center gap-3 px-4 py-3 text-sm md:px-6">
            {query.isError ? (
              <>
                <p role="alert">{whatFailed(query.error, m.flow__error())}</p>
                <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                  {m.provider__retry()}
                </Button>
              </>
            ) : (
              <p role="status">{m.provider__loading()}</p>
            )}
          </div>
        )}
        {steps.map((step, i) => {
          const { id, title, result, done, content } = step
          const open = chosen[id] ?? (!focus && first === id)
          const after = done ? steps.slice(i + 1).find((each) => !each.done) : undefined
          return (
            <Section
              key={id}
              title={title}
              result={result}
              step={i + 1}
              last={i === steps.length - 1}
              done={done}
              open={open}
              onOpenChange={(to) => set(id, to)}
              ref={(toggle) => {
                if (toggle) toggles.current.set(id, toggle)
                if (target === id) ref?.(toggle)
              }}
            >
              {content}
              {after && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    choose((all) => ({ ...all, [id]: false, [after.id]: true }))
                    goTo(after.id)
                  }}
                >
                  {m.settings__next({ title: after.title })}
                </Button>
              )}
            </Section>
          )
        })}
      </div>
      {data && !data.complete && (
        <div className="flex flex-wrap items-center gap-3 border-t px-4 py-4 text-sm md:px-6">
          <Button
            aria-disabled={!!missing || finish.isPending}
            onClick={() => !missing && !finish.isPending && finish.mutate()}
          >
            {m.setup__finish()}
          </Button>
          <p className="text-muted-foreground">{missing ?? m.settings__finishNote()}</p>
          {finish.isError && (
            <p role="alert" className="text-destructive">
              {whatFailed(finish.error, m.setup__failed())}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

const takeFocus = (button: HTMLButtonElement | null) => button?.focus()

/** The steps on the tracker of a new person. Their assistant can do them too; both save the same. */
export function FirstRun() {
  const { data } = useOnboarding()
  const finish = useFinish()
  // The button goes away with the steps, so focus moves to the one that replaces it.
  if (data?.complete && finish.isSuccess)
    return (
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <p role="status">{m.setup__complete()}</p>
        <Button size="sm" variant="ghost" ref={takeFocus} onClick={() => finish.reset()}>
          {m.setup__dismiss()}
        </Button>
      </div>
    )
  if (!data || data.complete) return null
  return (
    <section aria-labelledby="first-run" className="mx-auto mt-6 mb-6 max-w-4xl space-y-4">
      <div className="space-y-1">
        <h2 id="first-run" className="text-xl font-semibold tracking-tight">
          {m.setup__title()}
        </h2>
        <p className="text-sm text-muted-foreground">
          {data.assistant ? m.setup__intro({ name: data.assistant }) : m.setup__introAlone()}
        </p>
      </div>
      <SetupFlow finish={finish} />
    </section>
  )
}
