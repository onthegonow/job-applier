import { useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { byField, unlike, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import {
  onboardingKey,
  readOnboarding,
  resumeFiles,
  useFollowSetup,
  useSaveResume,
  useSuggestSearch,
  type Onboarding,
} from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'
import { SaveState } from './SaveState'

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
        <div className="min-w-0 flex-1 space-y-2">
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
      {save.isError && <p role="alert">{whatFailed(save.error, m.setup__failed())}</p>}
    </form>
  )
}

const papers = {
  letter: () => m.setup__paperLetter(),
  a4: () => m.setup__paperA4(),
  both: () => m.setup__paperBoth(),
}
type Paper = keyof typeof papers

type Layout = { paper: Paper; maxPages: number | null }
const layoutOf = ({ resume }: Onboarding): Layout => ({
  paper: resume?.paper ?? 'both',
  maxPages: resume?.maxPages ?? null,
})

/** Paper and length. A résumé set up by hand has its own, so these are not offered for it. */
function PreferencesForm(view: Onboarding) {
  const id = useId()
  const follow = useFollowSetup()
  const { now, change, ...state } = useAutosave<Layout, Onboarding>({
    name: 'resume-layout',
    queryKey: onboardingKey,
    view,
    read: readOnboarding,
    saved: layoutOf,
    merge: byField,
    send: (layout, before) => {
      const next = unlike(layout, layoutOf(before))
      return Object.keys(next).length
        ? desktop.post('/onboarding/resume/preferences', next)
        : readOnboarding()
    },
    onSaved: follow,
  })
  const shown = now!
  const [asked, ask] = useState<Paper>()
  const typed = useTyped<'pages'>('resume-pages', (_field, text) => {
    const maxPages = text.trim() ? Number(text) : null
    if (maxPages !== null && !(Number.isInteger(maxPages) && maxPages >= 1 && maxPages <= 10))
      return m.settings__pagesWrong()
    change((layout) => ({ ...layout, maxPages }))
  })
  const choose = (paper: Paper) => {
    // A size that goes takes a finished résumé out of use, so that waits for a yes.
    const drops = paper !== 'both' && paper !== shown.paper
    if (drops && view.resume?.reading === 'ready') return ask(paper)
    ask(undefined)
    if (paper !== shown.paper) change((layout) => ({ ...layout, paper }))
  }
  const problem = typed.problems.pages
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-2">
          <Label htmlFor={id + 'paper'}>{m.setup__paper()}</Label>
          <NativeSelect
            id={id + 'paper'}
            value={asked ?? shown.paper}
            onChange={(event) => choose(event.target.value as Paper)}
          >
            {(Object.keys(papers) as Paper[]).map((each) => (
              <NativeSelectOption key={each} value={each}>
                {papers[each]()}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor={id + 'pages'}>{m.setup__pages()}</Label>
          <Input
            id={id + 'pages'}
            type="number"
            min={1}
            max={10}
            step={1}
            aria-describedby={id + 'hint'}
            aria-invalid={!!problem}
            value={typed.text('pages', shown.maxPages?.toString() ?? '')}
            onChange={(event) => typed.type('pages', event.target.value)}
            onBlur={() => typed.leave('pages')}
            onKeyDown={(event) => event.key === 'Enter' && typed.leave('pages')}
          />
        </div>
      </div>
      {problem && (
        <p role="alert" className="text-sm">
          {problem}
        </p>
      )}
      {asked && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <p className="min-w-0 flex-1 basis-60">
            {m.settings__paperDrops({ paper: papers[asked]() })}
          </p>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              ask(undefined)
              change((layout) => ({ ...layout, paper: asked }))
            }}
          >
            {m.settings__paperOnly({ paper: papers[asked]() })}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => ask(undefined)}>
            {m.settings__paperKeep({ paper: papers[shown.paper]() })}
          </Button>
        </div>
      )}
      <p id={id + 'hint'} className="text-xs text-muted-foreground">
        {m.setup__pagesHint()}
      </p>
      <SaveState {...state} saved />
    </div>
  )
}

const analyses = {
  none: () => m.settings__analyzeNone(),
  reading: () => m.settings__analyzeReading(),
  ready: () => m.settings__analyzeReady(),
  settled: () => m.settings__analyzeReady(),
  no_text: () => m.setup__ideasNoText(),
  failed: () => m.settings__analyzeFailed(),
}

/** Reads the résumé for roles, industries and places to suggest. Nothing is chosen by it. */
function Analysis({ state }: { state: Onboarding['suggested']['state'] }) {
  const ask = useSuggestSearch()
  const busy = state === 'reading' || ask.isPending
  return (
    <section className="space-y-3">
      <div className="space-y-2">
        <h3 className="font-semibold">{m.settings__analyzeTitle()}</h3>
        <p role="status">{analyses[state]()}</p>
      </div>
      <Button
        size="sm"
        variant={state === 'none' ? 'default' : 'outline'}
        aria-disabled={busy}
        onClick={() => !busy && ask.mutate()}
      >
        {state === 'none' || state === 'reading'
          ? m.settings__analyze()
          : m.settings__analyzeAgain()}
      </Button>
      {ask.isError && (
        <p role="alert" className="text-destructive">
          {whatFailed(ask.error, m.settings__analyzeFailed())}
        </p>
      )}
    </section>
  )
}

export function ResumeSetting(view: Onboarding) {
  const { resume, suggested } = view
  return (
    <>
      <ResumeForm resume={resume} />
      {resume && <Analysis state={suggested.state} />}
      {resume && resume.reading !== 'none' && (
        <section className="space-y-3">
          <h3 className="font-semibold">{m.settings__resumeLayout()}</h3>
          <PreferencesForm {...view} />
        </section>
      )}
    </>
  )
}
