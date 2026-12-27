import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleDashed,
  LoaderCircle,
  Settings,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import { Card, CardTitle } from '@project/blocks/ui/card'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@project/blocks/ui/sheet'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useLanding } from '@/lib/landing'
import { onboardingKey } from '@/lib/onboarding'
import { problem } from '@/lib/preview'
import {
  assistantKey,
  assistantProblem,
  localTime,
  useAssistants,
  type Assistant,
  type Setup,
} from '@/lib/provider'
import { CopyButton } from './editor/BrowserRequest'
import { SearchSettings } from './Onboarding'

const dismissed = 'job-applier:setup-later'

function wasDismissed() {
  try {
    return sessionStorage.getItem(dismissed) !== null
  } catch {
    return false
  }
}

type Change = {
  choose?: string
  check?: string
  withoutThread?: string
  releaseThread?: boolean
  connect?: string
  disconnect?: string
}

function useSetup(open: boolean) {
  const client = useQueryClient()
  const query = useAssistants(open)
  const change = useMutation({
    mutationFn: (input: Change) => desktop.post('/assistant/setup', input),
    onMutate: () => client.cancelQueries({ queryKey: assistantKey }),
    onSuccess: (data) => {
      client.setQueryData<Setup>(assistantKey, data)
      // The first-run steps name the chosen assistant.
      void client.invalidateQueries({ queryKey: onboardingKey })
    },
  })
  return { data: query.data, query, change }
}

const bothNames = ({ assistants: [first, second] }: Setup) => ({
  first: first.name,
  second: second.name,
})

const stateIcons = {
  ready: Check,
  checking: LoaderCircle,
  unchecked: CircleDashed,
  problem: CircleAlert,
}

function AssistantCard({
  assistant,
  setup,
  change,
}: {
  assistant: Assistant
  setup: Setup
  change: ReturnType<typeof useSetup>['change']
}) {
  const heading = useId()
  const recheck = useRef<HTMLButtonElement>(null)
  const { id, name, installed, state } = assistant
  const chosen = setup.chosen === id
  const Icon = stateIcons[state]
  const text = {
    ready: m.provider__ready(),
    checking: m.provider__checking(),
    unchecked: m.provider__unchecked(),
    problem: assistantProblem(assistant),
  }[state]
  return (
    <Card variant="panel" role="group" aria-labelledby={heading}>
      <CardTitle>
        <span id={heading}>
          {chosen ? m.provider__inUse({ name }) : m.provider__name({ name })}
        </span>
      </CardTitle>
      <p role="status" className="flex items-start gap-2 text-sm">
        <Icon
          aria-hidden
          className={
            state === 'checking'
              ? 'mt-0.5 size-4 shrink-0 motion-safe:animate-spin'
              : state === 'problem' && installed
                ? 'mt-0.5 size-4 shrink-0 text-destructive'
                : 'mt-0.5 size-4 shrink-0'
          }
        />
        {text}
      </p>
      {installed && assistant.missing.browser && (
        <p className="text-sm">{m.provider__missingBrowser({ name })}</p>
      )}
      {installed && assistant.missing.mail && (
        <p className="text-sm">{m.provider__missingMail({ name })}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {installed && !chosen && (
          <Button
            size="sm"
            disabled={change.isPending}
            onClick={() =>
              // This button goes away with the choice, so focus moves to the one beside it.
              change.mutate({ choose: id }, { onSuccess: () => recheck.current?.focus() })
            }
          >
            {m.provider__use({ name })}
          </Button>
        )}
        {installed && (
          <Button
            size="sm"
            ref={recheck}
            variant="outline"
            aria-label={m.provider__checkLabel({ name })}
            disabled={state === 'checking'}
            onClick={() => change.mutate({ check: id })}
          >
            {m.provider__check()}
          </Button>
        )}
        {!installed && (
          <Button size="sm" variant="outline" asChild>
            <a href={assistant.download} target="_blank" rel="noreferrer">
              {m.provider__get({ name })}
              <ArrowUpRight aria-hidden />
            </a>
          </Button>
        )}
      </div>
    </Card>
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
  change: ReturnType<typeof useSetup>['change']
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
    <Card ref={region} variant="panel" role="region" tabIndex={-1} aria-labelledby={id}>
      <div className="space-y-2">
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
  change: ReturnType<typeof useSetup>['change']
}) {
  if (!tools) return null
  const connected = tools === 'connected'
  return (
    <section className="space-y-2">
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
        variant={connected ? 'ghost' : tools === 'shared' ? 'outline' : 'default'}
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

const mailKey = ['mail-settings']

/** Which mailbox email checks read. Until one is named, no email is checked. */
function MailSetting() {
  const client = useQueryClient()
  const field = useId()
  const saved = useQuery({
    queryKey: mailKey,
    queryFn: () => desktop.post('/editor/mail/settings', {}),
  })
  const [draft, edit] = useState<string>()
  const save = useMutation({
    mutationFn: (change: { mailbox?: string; enabled?: boolean }) =>
      desktop.post('/editor/mail/settings', change),
    onSuccess: (data) => {
      client.setQueryData(mailKey, data)
      edit(undefined)
      // The tray shows the email check only once a mailbox is set.
      void client.invalidateQueries({ queryKey: ['actions'] })
    },
  })
  if (!saved.data) return saved.isError ? <p role="alert">{m.flow__error()}</p> : null
  return (
    <section className="space-y-2">
      <h3 className="font-semibold">{m.provider__mailTitle()}</h3>
      <p>{m.provider__mailHelp()}</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate({ mailbox: (draft ?? '').trim() })
        }}
      >
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor={field}>{m.provider__mailbox()}</Label>
          <Input
            id={field}
            type="email"
            autoComplete="email"
            value={draft ?? saved.data.mailbox ?? ''}
            onChange={(event) => edit(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm" disabled={save.isPending || draft === undefined}>
          {m.provider__mailSave()}
        </Button>
      </form>
      <Label>
        <Checkbox
          checked={saved.data.enabled}
          disabled={save.isPending || !saved.data.mailbox}
          onCheckedChange={(on) => save.mutate({ enabled: on === true })}
        />
        {m.provider__mailAuto()}
      </Label>
      {save.isSuccess && <p role="status">{m.provider__mailSaved()}</p>}
      {save.isError && <p role="alert">{problem(save.error, m.flow__error())}</p>}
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

function SetupSteps({
  setup,
  change,
}: {
  setup: Setup
  change: ReturnType<typeof useSetup>['change']
}) {
  const { assistants, chosen, next } = setup
  const installed = assistants.filter((each) => each.installed)
  const about = assistants.find((each) => each.id === (chosen ?? setup.about))
  const names = bothNames(setup)
  // Once per opening. What was checked before is not checked again.
  const started = useRef(false)
  const { mutate } = change
  const unchecked = installed.some((each) => each.state === 'unchecked')
  useEffect(() => {
    if (started.current || !unchecked) return
    started.current = true
    mutate({ check: 'all' })
  }, [unchecked, mutate])
  return (
    <>
      {setup.unreadable && <p role="alert">{m.provider__unreadable()}</p>}
      <h3 className="font-semibold">
        {next === 'choose'
          ? m.provider__question(names)
          : next === 'done'
            ? m.provider__done({ name: about?.name ?? '' })
            : m.provider__assistants()}
      </h3>
      {!installed.length && <p>{m.provider__none(names)}</p>}
      {assistants.map((assistant) => (
        <AssistantCard key={assistant.id} assistant={assistant} setup={setup} change={change} />
      ))}
      {installed
        .filter(
          (each) => each === about || ['no_plugin', 'old_plugin'].includes(each.problem ?? ''),
        )
        .map((each) => (
          <MainThreadTools key={each.id} assistant={each} change={change} />
        ))}
      <MainThread setup={setup} assistant={about} change={change} />
    </>
  )
}

export function ProviderSetup() {
  const [opened, open] = useState<boolean>()
  const { data, query, change } = useSetup(!!opened)
  const preview = useQuery({
    queryKey: ['preview'],
    queryFn: () => desktop.post('/editor/preview', {}),
    staleTime: Infinity,
  })
  // First launch: nothing was chosen, so ask. A preview copy never does.
  const asks = preview.data?.preview === false && data?.chosen === null && !wasDismissed()
  if (opened === undefined && asks) open(true)
  // A Needs-you item about the assistant lands here.
  const search: { focus?: string } = useSearch({ strict: false })
  useLanding(search.focus === 'assistant' ? 'assistant' : undefined, true, () => open(true))
  const attention = !!data?.chosen && (data.next === 'fix' || data.next === 'install')
  const setOpen = (next: boolean) => {
    open(next)
    if (next) return
    change.reset()
    try {
      sessionStorage.setItem(dismissed, '1')
    } catch {
      // Closing still counts for this page.
    }
  }
  return (
    <Sheet open={!!opened} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          size="sm"
          variant={attention ? 'secondary' : 'ghost'}
          aria-label={attention ? m.provider__settingsAttention() : m.provider__settings()}
          title={m.provider__settings()}
        >
          {attention ? <CircleAlert aria-hidden /> : <Settings aria-hidden />}
          <span className="hidden md:inline">{m.provider__settings()}</span>
        </Button>
      </SheetTrigger>
      <SheetContent closeLabel={m.provider__close()} className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{m.provider__settings()}</SheetTitle>
          <SheetDescription>{data && m.provider__intro(bothNames(data))}</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-4 text-sm">
          {data ? (
            <SetupSteps setup={data} change={change} />
          ) : query.isError ? (
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              {m.provider__retry()}
            </Button>
          ) : (
            <p role="status">{m.provider__loading()}</p>
          )}
          {change.isError && <p role="alert">{problem(change.error, m.provider__failed())}</p>}
          <SearchSettings />
          {preview.data?.preview === false && <MailSetting />}
          <SheetClose asChild>
            <Button size="sm" variant={data?.next === 'done' ? 'default' : 'outline'}>
              {data?.next === 'done' ? m.provider__finish() : m.provider__later()}
            </Button>
          </SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  )
}
