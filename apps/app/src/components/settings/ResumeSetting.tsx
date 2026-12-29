import { useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { useDraft } from '@/lib/draft'
import {
  resumeFiles,
  useSavePreferences,
  useSaveResume,
  useSuggestSearch,
  type Onboarding,
} from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'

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

/** Paper and length. A résumé set up by hand has its own, so these are not offered for it. */
function PreferencesForm({ resume }: { resume: NonNullable<Onboarding['resume']> }) {
  const id = useId()
  const { draft, edit, saved } = useDraft<{ paper: Paper; pages: string }>('resume-preferences')
  const save = useSavePreferences()
  const shown = {
    paper: resume.paper ?? 'both',
    pages: resume.maxPages?.toString() ?? '',
    ...draft,
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate(
          { paper: shown.paper, maxPages: shown.pages ? Number(shown.pages) : null },
          { onSuccess: () => saved(shown) },
        )
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={id + 'paper'}>{m.setup__paper()}</Label>
          <NativeSelect
            id={id + 'paper'}
            value={shown.paper}
            onChange={(event) => edit({ paper: event.target.value as Paper })}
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
            onChange={(event) => edit({ pages: event.target.value })}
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
      {save.isError && <p role="alert">{whatFailed(save.error, m.setup__failed())}</p>}
    </form>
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
      <div className="space-y-1">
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

export function ResumeSetting({ resume, suggested }: Onboarding) {
  return (
    <>
      <ResumeForm resume={resume} />
      {resume && <Analysis state={suggested.state} />}
      {resume && resume.reading !== 'none' && (
        <section className="space-y-3">
          <h3 className="font-semibold">{m.settings__resumeLayout()}</h3>
          <PreferencesForm resume={resume} />
        </section>
      )}
    </>
  )
}
