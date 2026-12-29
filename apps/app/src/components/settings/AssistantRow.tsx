import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUpRight,
  Asterisk,
  Check,
  ChevronDown,
  LoaderCircle,
  MessageCircle,
  RefreshCw,
  X,
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type Ref } from 'react'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { onboardingKey } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'
import {
  assistantKey,
  assistantProblem,
  localTime,
  useAssistants,
  type Assistant,
  type Setup,
} from '@/lib/provider'
import { CopyButton } from '../editor/BrowserRequest'

type Input = {
  choose?: string
  /** Each is checked in turn. `all` stands for those that were never checked. */
  check?: string[]
  withoutThread?: string
  releaseThread?: boolean
  connect?: string
  disconnect?: string
}

function useChange() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ check = [], ...input }: Input) => {
      let setup = check.length ? undefined : await desktop.post('/assistant/setup', input)
      for (const id of check) setup = await desktop.post('/assistant/setup', { check: id })
      return setup
    },
    onMutate: () => client.cancelQueries({ queryKey: assistantKey }),
    onSuccess: (data) => {
      if (data) client.setQueryData<Setup>(assistantKey, data)
      // The setup steps name the chosen assistant.
      void client.invalidateQueries({ queryKey: onboardingKey })
    },
  })
}
type Change = ReturnType<typeof useChange>

const bothNames = ({ assistants: [first, second] }: Setup) => ({
  first: first.name,
  second: second.name,
})

const stateOf = (assistant: Assistant) =>
  ({
    ready: m.provider__ready,
    checking: m.provider__checking,
    unchecked: m.provider__unchecked,
    problem: () => assistantProblem(assistant),
  })[assistant.state]()

const icons = { chat: MessageCircle, asterisk: Asterisk }
/** Each state has its own mark, so that none is told by its color alone. */
const marks = {
  ready: { color: 'bg-filled text-white', Icon: Check },
  problem: { color: 'bg-destructive text-background', Icon: X },
  checking: { color: 'bg-foreground text-background', Icon: LoaderCircle },
  unchecked: { color: 'border-2 border-input bg-background', Icon: undefined },
}

/** One assistant as an icon. A press chooses it, or shows how to get it. */
function AssistantButton({
  assistant,
  chosen,
  onPress,
  ref,
}: {
  assistant: Assistant
  chosen: boolean
  onPress: () => void
  ref?: Ref<HTMLButtonElement>
}) {
  const { id, name, installed, state } = assistant
  const about = chosen ? m.settings__assistantInUse({ name }) : m.provider__name({ name })
  const label = m.settings__assistantLabel({ name: about, state: stateOf(assistant) ?? '' })
  const Mark = icons[assistant.icon]
  const { color, Icon } = marks[installed ? state : 'unchecked']
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          size="icon"
          variant={chosen ? 'secondary' : 'ghost'}
          aria-pressed={chosen}
          aria-label={label}
          className="relative"
          onClick={onPress}
        >
          <Mark aria-hidden className="size-5" />
          <span
            aria-hidden
            className={`absolute end-0 bottom-0 flex size-3.5 items-center justify-center rounded-full ring-2 ring-background ${color}`}
          >
            {Icon && (
              <Icon
                strokeWidth={4}
                className={state === 'checking' ? 'size-2.5 motion-safe:animate-spin' : 'size-2.5'}
              />
            )}
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{label}</TooltipContent>
    </Tooltip>
  )
}

/** Both assistants in words: how each one is, and what to press. */
function Assistants({ setup, change }: { setup: Setup; change: Change }) {
  return (
    <ul className="divide-y">
      {setup.assistants.map((assistant) => {
        const { id, name, installed, missing, download } = assistant
        return (
          <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0">
            <div className="min-w-0 flex-1 basis-60 space-y-1">
              <p className="font-medium">
                {setup.chosen === id
                  ? m.settings__assistantInUse({ name })
                  : m.provider__name({ name })}
              </p>
              <p role="status" className="text-muted-foreground">
                {stateOf(assistant)}
              </p>
              {installed && missing.browser && <p>{m.provider__missingBrowser({ name })}</p>}
              {installed && missing.mail && <p>{m.provider__missingMail({ name })}</p>}
            </div>
            {installed && setup.chosen !== id && (
              <Button
                size="sm"
                variant={setup.chosen ? 'outline' : 'default'}
                aria-disabled={change.isPending}
                onClick={() => !change.isPending && change.mutate({ choose: id })}
              >
                {m.provider__use({ name })}
              </Button>
            )}
            {!installed && (
              <Button size="sm" variant="outline" asChild>
                <a href={download} target="_blank" rel="noreferrer">
                  {m.provider__get({ name })}
                  <ArrowUpRight aria-hidden />
                </a>
              </Button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const threadProblem = ({ state, name }: NonNullable<Setup['mainThread']>) => {
  switch (state) {
    case 'waiting':
      return m.provider__threadWaiting()
    case 'stale':
      return m.provider__threadStale({ name })
    case 'no_heartbeat':
      return m.provider__threadNoSchedule()
    case 'old_plugin':
      return m.provider__fixOldPlugin({ name })
    case 'checking':
      return null
  }
}

const timeOf = (at?: number | null) => (at ? localTime(at) : null)

const threadWake = (wake: NonNullable<Setup['mainThread']>['wake']) =>
  wake === 'plugin'
    ? m.provider__threadWakePlugin()
    : wake === 'message'
      ? m.provider__threadWakeMessage()
      : m.provider__threadWakeCheck()

/** Which thread is the main one, however it was chosen. The thread itself does the choosing. */
function MainThread({
  setup: { mainThread },
  assistant,
  change,
}: {
  setup: Setup
  assistant?: Assistant
  change: Change
}) {
  const id = useId()
  const region = useRef<HTMLDivElement>(null)
  const [former, release] = useState<string>()
  const choosing = assistant?.installed && usesThread(assistant) ? assistant : undefined
  if (!mainThread && !choosing && !former) return null
  const trouble = mainThread && threadProblem(mainThread)
  const bound = timeOf(mainThread?.boundAt)
  const lastCheck = timeOf(mainThread?.lastCheck)
  // Its tools come with a plugin that is not there yet.
  const unconnected = choosing?.tools === 'not_connected'
  return (
    <Card ref={region} variant="plain" role="region" tabIndex={-1} aria-labelledby={id}>
      <div className="space-y-3">
        <h3 id={id} className="font-semibold">
          {m.provider__threadTitle()}
        </h3>
        <div role="status" className="space-y-2">
          {mainThread && (
            <>
              <p>{m.provider__threadChosen({ name: mainThread.name })}</p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                <dt className="text-muted-foreground">{m.provider__threadBound()}</dt>
                <dd>{bound ? asI18n(bound) : m.provider__threadBoundUnknown()}</dd>
                <dt className="text-muted-foreground">{m.provider__threadLastCheck()}</dt>
                <dd>{lastCheck ? asI18n(lastCheck) : m.provider__threadNever()}</dd>
                <dt className="text-muted-foreground">{m.provider__threadWake()}</dt>
                <dd>{threadWake(mainThread.wake)}</dd>
              </dl>
              {trouble && <p>{trouble}</p>}
            </>
          )}
          {!mainThread && former && <p>{m.provider__threadReleased({ name: former })}</p>}
        </div>
        {mainThread && (
          <Button
            size="sm"
            variant="outline"
            aria-disabled={change.isPending}
            onClick={() => {
              if (change.isPending) return
              const { name } = mainThread
              change.mutate(
                { releaseThread: true },
                {
                  onSuccess: () => {
                    release(name)
                    // This button goes away with the thread, so focus moves to its section.
                    region.current?.focus()
                  },
                },
              )
            }}
          >
            {m.provider__threadRelease()}
          </Button>
        )}
        {choosing && unconnected && (
          <p>{m.provider__threadConnectFirst({ name: choosing.name })}</p>
        )}
        {choosing && !unconnected && (
          <>
            <p>
              {mainThread
                ? m.provider__threadChange({ name: choosing.name })
                : m.provider__threadHelp({ name: choosing.name })}
            </p>
            <p className="rounded-md border bg-muted p-3 text-xs">{m.provider__threadPrompt()}</p>
            <CopyButton label={m.provider__threadCopy()} text={m.provider__threadPrompt()} />
          </>
        )}
        {!mainThread && choosing?.thread === 'open' && (
          <Button
            size="sm"
            variant="ghost"
            disabled={change.isPending}
            onClick={() => change.mutate({ withoutThread: choosing.id })}
          >
            {m.provider__threadLater()}
          </Button>
        )}
      </div>
    </Card>
  )
}

/** The plugin that gives the main thread the app's tools. It is installed only by this button. */
function MainThreadTools({
  assistant: { id, name, tools },
  change,
}: {
  assistant: Assistant
  change: Change
}) {
  if (!tools) return null
  const connected = tools === 'connected'
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">{m.provider__toolsTitle({ name })}</h3>
      <p role="status">
        {{
          connected: m.provider__toolsConnected,
          not_connected: m.provider__toolsHelp,
          out_of_date: m.provider__toolsOutOfDate,
          turned_off: m.provider__toolsOff,
          other_copy: m.provider__toolsOther,
          shared: m.provider__toolsShared,
          unknown: m.provider__toolsUnknown,
        }[tools]({ name })}
      </p>
      {/* One button that changes its label. It is never disabled, which would drop focus from it. */}
      <Button
        size="sm"
        variant={connected || tools === 'shared' ? 'outline' : 'default'}
        aria-disabled={change.isPending}
        onClick={() => {
          if (!change.isPending) change.mutate(connected ? { disconnect: id } : { connect: id })
        }}
      >
        {connected
          ? m.provider__toolsDisconnect()
          : tools === 'out_of_date'
            ? m.provider__toolsUpdate()
            : m.provider__toolsConnect({ name })}
      </Button>
    </section>
  )
}

/** The thread matters once the assistant works, or when it is what keeps it from working. */
const usesThread = ({ state, problem, thread }: Assistant) =>
  state === 'ready' ||
  problem === 'no_thread' ||
  problem === 'old_plugin' ||
  problem === 'not_listening' ||
  thread === 'chosen'

/** Whether something needs the person, so the details open by themselves. */
function needsPerson({ assistants, about, chosen, mainThread, next, unreadable }: Setup) {
  const subject = assistants.find(({ id }) => id === (chosen ?? about))
  return (
    unreadable ||
    ['install', 'choose', 'fix', 'thread'].includes(next) ||
    !!subject?.missing.browser ||
    !!subject?.missing.mail ||
    ['out_of_date', 'turned_off', 'other_copy', 'unknown'].includes(subject?.tools ?? '') ||
    ['stale', 'no_heartbeat', 'old_plugin'].includes(mainThread?.state ?? '')
  )
}

/** The row's own words: which assistant works, and how its main thread is. */
function summary(setup: Setup, needy: boolean) {
  const { assistants, chosen, about, mainThread, next } = setup
  const assistant = assistants.find(({ id }) => id === (chosen ?? about))
  if (next === 'choose') return { title: m.provider__question(bothNames(setup)) }
  if (!assistant) return { title: m.settings__assistantNone(bothNames(setup)) }
  const { name, state, installed } = assistant
  const title = !installed
    ? m.settings__assistantMissing({ name })
    : {
        ready: m.settings__assistantReady,
        checking: m.settings__assistantChecking,
        unchecked: m.settings__assistantUnchecked,
        problem: m.settings__assistantAttention,
      }[state]({ name })
  // What stops the assistant matters more than its thread.
  if (state === 'problem') return { title, note: assistantProblem(assistant) }
  const lastCheck = mainThread?.lastCheck
  const note = !mainThread
    ? m.settings__threadNone()
    : mainThread.state !== 'checking' && needy
      ? m.settings__threadAttention({ name: mainThread.name })
      : lastCheck
        ? m.settings__threadHeard({ name: mainThread.name, when: localTime(lastCheck) })
        : m.settings__threadIn({ name: mainThread.name })
  return { title, note }
}

/** The first step: which assistant works, in one slim row. The rest opens only when it matters. */
export function AssistantRow({ ref }: { ref?: Ref<HTMLButtonElement> }) {
  const id = useId()
  const query = useAssistants(true)
  const change = useChange()
  const [toggled, toggle] = useState<boolean>()
  const setup = query.data
  // Once for each visit. What was checked before is not checked again.
  const started = useRef(false)
  const { mutate } = change
  const unchecked = !!setup?.assistants.some((each) => each.installed && each.state === 'unchecked')
  useEffect(() => {
    if (started.current || !unchecked) return
    started.current = true
    mutate({ check: ['all'] })
  }, [unchecked, mutate])
  if (!setup)
    return (
      <div className="flex min-h-16 items-center gap-3 px-4 text-sm md:px-6">
        {query.isError ? (
          <>
            <p role="alert">{whatFailed(query.error, m.settings__assistantUnread())}</p>
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              {m.provider__retry()}
            </Button>
          </>
        ) : (
          <p role="status">{m.provider__loading()}</p>
        )}
      </div>
    )
  const { assistants, chosen, about } = setup
  const installed = assistants.filter((each) => each.installed)
  const subject = assistants.find((each) => each.id === (chosen ?? about))
  const needy = needsPerson(setup)
  const open = toggled ?? needy
  const checking = installed.some(({ state }) => state === 'checking')
  const { title, note } = summary(setup, needy)
  const plugins = installed.filter(
    (each) => each === subject || ['no_plugin', 'old_plugin'].includes(each.problem ?? ''),
  )
  return (
    <TooltipProvider>
      <Collapsible open={open} onOpenChange={toggle} role="region" aria-labelledby={id}>
        <div className="flex min-h-16 items-center gap-x-3 px-4 py-3 md:gap-x-4 md:px-6">
          <div className="-ms-2 flex items-center gap-1">
            {assistants.map((assistant, i) => (
              <AssistantButton
                key={assistant.id}
                ref={i ? undefined : ref}
                assistant={assistant}
                chosen={chosen === assistant.id}
                onPress={() => {
                  if (!assistant.installed) toggle(true)
                  else if (chosen !== assistant.id && !change.isPending)
                    mutate({ choose: assistant.id })
                }}
              />
            ))}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={m.provider__check()}
                  aria-disabled={checking || change.isPending || !installed.length}
                  onClick={() => {
                    if (checking || change.isPending) return
                    mutate({ check: chosen ? [chosen] : installed.map((each) => each.id) })
                  }}
                >
                  <RefreshCw aria-hidden className={checking ? 'motion-safe:animate-spin' : ''} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{m.provider__check()}</TooltipContent>
            </Tooltip>
          </div>
          <div role="status" className="min-w-0 flex-1">
            <h2 id={id} className="text-sm font-semibold">
              {title}
            </h2>
            {note && <p className="text-sm text-muted-foreground">{note}</p>}
          </div>
          <CollapsibleTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              className="-me-3 self-start sm:self-center"
              aria-label={open ? m.settings__detailsHide() : m.settings__details()}
            >
              <span className="max-sm:hidden">
                {open ? m.settings__detailsHide() : m.settings__details()}
              </span>
              <ChevronDown aria-hidden className={open ? 'rotate-180' : ''} />
            </Button>
          </CollapsibleTrigger>
        </div>
        {change.isError && (
          <p role="alert" className="px-4 pb-4 text-sm text-destructive md:px-6">
            {whatFailed(change.error, m.settings__assistantFailed())}
          </p>
        )}
        <CollapsibleContent>
          <div className="space-y-5 border-t px-4 py-5 text-sm md:px-6">
            {setup.unreadable && <p role="alert">{m.provider__unreadable()}</p>}
            <Assistants setup={setup} change={change} />
            {(plugins.length > 0 || setup.mainThread) && (
              <div className="grid gap-6 border-t pt-5 md:grid-cols-2">
                {plugins.map((each) => (
                  <MainThreadTools key={each.id} assistant={each} change={change} />
                ))}
                <MainThread setup={setup} assistant={subject} change={change} />
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </TooltipProvider>
  )
}
