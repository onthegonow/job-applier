import { Check, CircleDashed } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import {
  resumeFiles,
  useFinish,
  useOnboarding,
  useSavePreferences,
  useSaveResume,
  useSaveSearch,
  useSuggestSearch,
  type Onboarding,
} from '@/lib/onboarding'
import { usePaneChoice } from '@/lib/pane'
import { studyOf, usePeerStudies, useStartStudy, type Started } from '@/lib/peers'
import { problem } from '@/lib/preview'
import { useAutomationRefusal } from '@/lib/provider'
import { BrowserSetup } from './BrowserSetup'

type Waiting = 'unread' | 'reading' | 'review' | 'failed' | 'no_text'
const readings: Record<Waiting, () => I18nString> = {
  unread: () => m.resume__state_unread(),
  reading: () => m.resume__state_reading(),
  review: () => m.resume__state_review(),
  failed: () => m.resume__state_failed(),
  no_text: () => m.resume__state_no_text(),
}

function ResumeForm({ resume }: { resume: Onboarding['resume'] }) {
  const field = useId()
  const input = useRef<HTMLInputElement>(null)
  const [file, choose] = useState<File>()
  const save = useSaveResume()
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!file) return
        save.mutate(file, {
          onSuccess: () => {
            choose(undefined)
            if (input.current) input.current.value = ''
          },
        })
      }}
    >
      {resume && (
        <p className="wrap-anywhere">
          {m.setup__resumeSaved({
            name: resume.file,
            date: new Date(resume.savedAt).toLocaleDateString(),
          })}
        </p>
      )}
      {resume && resume.reading !== 'none' && resume.reading !== 'ready' && (
        <p className="flex flex-wrap items-center gap-2">
          {readings[resume.reading]()}
          <Button asChild size="sm" variant="link">
            <Link to="/app/resume">{m.resume__open()}</Link>
          </Button>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor={field}>
            {resume ? m.setup__resumeReplace() : m.setup__resumeChoose()}
          </Label>
          <Input
            id={field}
            ref={input}
            type="file"
            accept={resumeFiles}
            onChange={(event) => choose(event.target.files?.[0])}
          />
        </div>
        <Button type="submit" size="sm" disabled={!file || save.isPending}>
          {m.setup__resumeSave()}
        </Button>
      </div>
      {save.isSuccess && <p role="status">{m.setup__saved()}</p>}
      {save.isError && <p role="alert">{problem(save.error, m.setup__failed())}</p>}
    </form>
  )
}

const papers = {
  letter: () => m.setup__paperLetter(),
  a4: () => m.setup__paperA4(),
  both: () => m.setup__paperBoth(),
}
type Paper = keyof typeof papers

/** Paper and length. A résumé set up by hand has its own, so these are not offered for it. */
function PreferencesForm({ resume }: { resume: NonNullable<Onboarding['resume']> }) {
  const id = useId()
  const [draft, edit] = useState<{ paper: Paper; pages: string }>()
  const save = useSavePreferences()
  const shown = draft ?? {
    paper: resume.paper ?? 'both',
    pages: resume.maxPages?.toString() ?? '',
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate(
          { paper: shown.paper, maxPages: shown.pages ? Number(shown.pages) : null },
          { onSuccess: () => edit(undefined) },
        )
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={id + 'paper'}>{m.setup__paper()}</Label>
          <NativeSelect
            id={id + 'paper'}
            value={shown.paper}
            onChange={(event) => edit({ ...shown, paper: event.target.value as Paper })}
          >
            {(Object.keys(papers) as Paper[]).map((each) => (
              <NativeSelectOption key={each} value={each}>
                {papers[each]()}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor={id + 'pages'}>{m.setup__pages()}</Label>
          <Input
            id={id + 'pages'}
            type="number"
            min={1}
            max={10}
            step={1}
            aria-describedby={id + 'hint'}
            value={shown.pages}
            onChange={(event) => edit({ ...shown, pages: event.target.value })}
          />
        </div>
        <Button type="submit" size="sm" disabled={!draft || save.isPending}>
          {m.setup__preferencesSave()}
        </Button>
      </div>
      <p id={id + 'hint'} className="text-xs text-muted-foreground">
        {m.setup__pagesHint()}
      </p>
      {save.isSuccess && !draft && <p role="status">{m.setup__saved()}</p>}
      {save.isError && <p role="alert">{problem(save.error, m.setup__failed())}</p>}
    </form>
  )
}

export const workplaces = {
  onsite: () => m.setup__onsite(),
  hybrid: () => m.setup__hybrid(),
  remote: () => m.setup__remote(),
}
type Workplace = keyof typeof workplaces
const everyWorkplace = Object.keys(workplaces) as Workplace[]

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
const written = (search: Onboarding['search']) => ({
  roles: search?.roles.join('\n') ?? '',
  locations: search?.locations.join('\n') ?? '',
  keywords: search?.keywords.join('\n') ?? '',
  exclude: search?.exclude.join('\n') ?? '',
  queries: search?.queries.join('\n') ?? '',
  workplaces: search?.workplaces.length ? search.workplaces : everyWorkplace,
})

type Ideas = NonNullable<Onboarding['suggested']['ideas']>

/** What the résumé suggests. It only fills in the form; saving stays with the person. */
function SearchIdeas({
  resume,
  suggested,
  onUse,
}: Pick<Onboarding, 'resume' | 'suggested'> & { onUse: (ideas: Ideas) => void }) {
  const title = useId()
  const ask = useSuggestSearch()
  if (!resume) return null
  const { state } = suggested
  // Once they are answered they are here only for the assistant, when the person asks for them.
  const ideas = state === 'settled' ? null : suggested.ideas
  const groups = ideas
    ? ([
        [m.setup__roles(), ideas.roles],
        [m.setup__locations(), ideas.locations],
        [
          m.setup__workplaces(),
          ideas.workplaces.map(({ text, reason }) => ({ text: workplaces[text](), reason })),
        ],
        [m.setup__keywords(), ideas.keywords],
        [m.setup__exclude(), ideas.exclude],
      ] as const)
    : []
  return (
    <section aria-labelledby={title} className="space-y-2 rounded-lg border p-3">
      <h4 id={title} className="font-medium">
        {m.setup__ideas()}
      </h4>
      <div role="status">
        {state === 'reading' && m.setup__ideasReading()}
        {state === 'no_text' && m.setup__ideasNoText()}
        {state === 'failed' && m.setup__ideasFailed()}
        {state === 'ready' && m.setup__ideasNote()}
      </div>
      {groups.map(
        ([label, items]) =>
          items.length > 0 && (
            <div key={label}>
              <p className="text-xs text-muted-foreground">{label}</p>
              <ul className="list-disc ps-5 wrap-anywhere">
                {items.map(({ text, reason }) => (
                  <li key={text}>{m.setup__idea({ text, reason })}</li>
                ))}
              </ul>
            </div>
          ),
      )}
      <div className="flex flex-wrap gap-2">
        {ideas && (
          <Button type="button" size="sm" variant="outline" onClick={() => onUse(ideas)}>
            {m.setup__ideasUse()}
          </Button>
        )}
        {state !== 'reading' && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={ask.isPending}
            onClick={() => ask.mutate()}
          >
            {m.setup__ideasAsk()}
          </Button>
        )}
      </div>
      {ask.isError && <p role="alert">{problem(ask.error, m.setup__failed())}</p>}
    </section>
  )
}

function SearchForm({ search, resume, suggested }: Onboarding) {
  const id = useId()
  const [draft, edit] = useState<ReturnType<typeof written>>()
  const save = useSaveSearch()
  const shown = draft ?? written(search)
  const area = (
    name: 'roles' | 'locations' | 'keywords' | 'exclude' | 'queries',
    label: I18nString,
    hint: I18nString,
  ) => (
    <div className="space-y-1">
      <Label htmlFor={id + name}>{label}</Label>
      <Textarea
        id={id + name}
        rows={2}
        aria-describedby={id + name + 'hint'}
        value={shown[name]}
        onChange={(event) => edit({ ...shown, [name]: event.target.value })}
      />
      <p id={id + name + 'hint'} className="text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  )
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate(
          {
            roles: lines(shown.roles),
            locations: lines(shown.locations),
            keywords: lines(shown.keywords),
            exclude: lines(shown.exclude),
            queries: lines(shown.queries),
            // Every box ticked is no preference.
            workplaces:
              shown.workplaces.length === everyWorkplace.length ? [] : [...shown.workplaces],
          },
          { onSuccess: () => edit(undefined) },
        )
      }}
    >
      <SearchIdeas
        resume={resume}
        suggested={suggested}
        onUse={(ideas) => {
          const text = (items: { text: string }[]) => items.map((item) => item.text).join('\n')
          edit({
            roles: text(ideas.roles),
            locations: text(ideas.locations),
            keywords: text(ideas.keywords),
            exclude: text(ideas.exclude),
            queries: shown.queries,
            workplaces: ideas.workplaces.length
              ? ideas.workplaces.map((item) => item.text)
              : everyWorkplace,
          })
        }}
      />
      {area('roles', m.setup__roles(), m.setup__rolesHint())}
      {area('locations', m.setup__locations(), m.setup__locationsHint())}
      <div role="group" aria-label={m.setup__workplaces()} className="flex flex-wrap gap-4">
        {everyWorkplace.map((each) => (
          <Label key={each}>
            <Checkbox
              checked={shown.workplaces.includes(each)}
              onCheckedChange={(on) =>
                edit({
                  ...shown,
                  workplaces: everyWorkplace.filter((one) =>
                    one === each ? on === true : shown.workplaces.includes(one),
                  ),
                })
              }
            />
            {workplaces[each]()}
          </Label>
        ))}
      </div>
      {area('keywords', m.setup__keywords(), m.setup__keywordsHint())}
      {area('exclude', m.setup__exclude(), m.setup__excludeHint())}
      {area('queries', m.setup__queries(), m.setup__queriesHint())}
      <Button
        type="submit"
        size="sm"
        disabled={save.isPending || !draft || !lines(shown.roles).length}
      >
        {m.setup__searchSave()}
      </Button>
      {save.isSuccess && !draft && <p role="status">{m.setup__saved()}</p>}
      {save.isError && <p role="alert">{problem(save.error, m.setup__failed())}</p>}
    </form>
  )
}

function Step({
  done,
  open = m.setup__open(),
  title,
  children,
}: {
  done: boolean
  /** What to call it while it is not done. */
  open?: I18nString
  title: I18nString
  children: ReactNode
}) {
  const Icon = done ? Check : CircleDashed
  return (
    <li className="flex items-start gap-2">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap gap-x-2">
          <h3 className="font-medium">{title}</h3>
          <span className="text-muted-foreground">{done ? m.setup__done() : open}</span>
        </div>
        {children}
      </div>
    </li>
  )
}

/** Offers a study of the first role. It is optional, so it never holds up the setup. */
function PeersStep({ role }: { role: string }) {
  const navigate = useNavigate()
  const refusal = useAutomationRefusal()
  const { data } = usePeerStudies()
  const start = useStartStudy()
  const [offer, remember] = usePaneChoice('peers-offer', 'open', ['open', 'skipped'])
  const button = useRef<HTMLButtonElement>(null)
  const skipped = offer === 'skipped'
  const study = studyOf(data?.studies, role)
  return (
    <Step
      done={!!study}
      open={skipped ? m.peers__onboardSkipped() : m.peers__onboardOptional()}
      title={m.peers__onboardTitle()}
    >
      {!skipped && !study && <p>{m.peers__onboardNote({ role })}</p>}
      <div className="flex flex-wrap gap-2">
        {study ? (
          <Button asChild size="sm" variant="outline">
            <Link to="/app/peers" search={{ study: study.id }}>
              {m.peers__onboardOpen()}
            </Link>
          </Button>
        ) : (
          <>
            <Button
              ref={button}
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
            {!skipped && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  remember('skipped')
                  // This button goes away, so focus moves to the one beside it.
                  button.current?.focus()
                }}
              >
                {m.peers__onboardSkip()}
              </Button>
            )}
          </>
        )}
      </div>
      {start.isError && <p role="alert">{problem(start.error, m.peers__startFailed())}</p>}
    </Step>
  )
}

const takeFocus = (button: HTMLButtonElement | null) => button?.focus()

/** The first-run steps. The person does them here or with their assistant; both save the same. */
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
  const { assistant, resume, search, browser } = data
  const signedIn = browser.use === 'person' || browser.linkedin === 'signed_in'
  return (
    <section
      aria-labelledby="first-run"
      className="mb-3 space-y-4 rounded-xl border bg-background p-4 text-sm shadow-sm"
    >
      <div className="space-y-1">
        <h2 id="first-run" className="font-semibold">
          {m.setup__title()}
        </h2>
        <p>{assistant ? m.setup__intro({ name: asI18n(assistant) }) : m.setup__introAlone()}</p>
      </div>
      <ol className="space-y-4">
        <Step done={!!assistant} title={m.setup__assistant()}>
          <p>
            {assistant
              ? m.setup__assistantChosen({ name: asI18n(assistant) })
              : m.setup__assistantOpen()}
          </p>
        </Step>
        <Step done={!!resume} title={m.setup__resume()}>
          <ResumeForm resume={resume} />
        </Step>
        <Step done={!!search} title={m.setup__search()}>
          <SearchForm {...data} />
        </Step>
        {search?.roles[0] && <PeersStep role={search.roles[0]} />}
        <Step done={signedIn} title={m.browser__title()}>
          <BrowserSetup />
        </Step>
      </ol>
      <Button
        size="sm"
        disabled={!resume || !search || finish.isPending}
        onClick={() => finish.mutate()}
      >
        {m.setup__finish()}
      </Button>
      {finish.isError && <p role="alert">{problem(finish.error, m.setup__failed())}</p>}
    </section>
  )
}

/** The stored résumé and search in Settings. Until setup is done, the tracker shows them. */
export function SearchSettings() {
  const { data, isError } = useOnboarding()
  if (!data) return isError ? <p role="alert">{m.flow__error()}</p> : null
  if (!data.complete) return null
  return (
    <>
      <section className="space-y-2">
        <h3 className="font-semibold">{m.setup__resume()}</h3>
        <ResumeForm resume={data.resume} />
        {data.resume && data.resume.reading !== 'none' && <PreferencesForm resume={data.resume} />}
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">{m.setup__search()}</h3>
        <SearchForm {...data} />
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">{m.browser__title()}</h3>
        <BrowserSetup />
      </section>
    </>
  )
}
