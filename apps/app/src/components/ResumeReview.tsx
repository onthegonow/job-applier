import { useEffect, useId } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useDraft } from '@/lib/draft'
import { onboardingKey } from '@/lib/onboarding'
import { problem } from '@/lib/preview'

const read = () => desktop.post('/onboarding/resume/reading', {})
type Reading = Awaited<ReturnType<typeof read>>
type Resume = NonNullable<Reading['review']>['resume']

const readingKey = ['resume-reading']
/** The main résumé's reading. It moves on by itself, or in the assistant's conversation. */
export function useResumeReading() {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: readingKey,
    queryFn: read,
    refetchInterval: ({ state }) =>
      state.data && ['reading', 'review'].includes(state.data.state) ? 3000 : false,
  })
  const state = query.data?.state
  useEffect(() => {
    if (state !== 'ready') return
    // The editor and the letters can open now.
    void client.invalidateQueries({ queryKey: ['setup'] })
    void client.invalidateQueries({ queryKey: onboardingKey })
  }, [state, client])
  return query
}

function useAnswer<Input>(mutationFn: (input: Input) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => client.invalidateQueries({ queryKey: readingKey }),
  })
}
const readAgain = (note: string | undefined) => desktop.post('/onboarding/resume/again', { note })
const approve = (revision: number) => desktop.post('/onboarding/resume/approve', { revision })

function Bullets({ items }: { items: string[] }) {
  if (!items.length) return null
  return (
    <ul className="list-disc space-y-1 ps-5">
      {items.map((text, index) => (
        <li key={index}>{asI18n(text)}</li>
      ))}
    </ul>
  )
}
const Paragraphs = ({ items }: { items: string[] }) =>
  items.map((text, index) => <p key={index}>{asI18n(text)}</p>)

function Copy({ resume }: { resume: Resume }) {
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div>
        <h2 className="text-lg font-semibold">{asI18n(resume.name)}</h2>
        {resume.headline && <p>{asI18n(resume.headline)}</p>}
        <p className="flex flex-wrap gap-x-4 text-muted-foreground">
          {resume.contacts.map(({ text }, index) => (
            <span key={index}>{asI18n(text)}</span>
          ))}
        </p>
      </div>
      <Paragraphs items={resume.summary} />
      {resume.sections.map((section, index) => (
        <section key={index} className="space-y-2">
          <h3 className="border-b font-semibold">{asI18n(section.heading)}</h3>
          <Paragraphs items={section.text} />
          <Bullets items={section.bullets} />
          {section.entries.map((entry, at) => (
            <div key={at} className="space-y-1">
              <p className="flex flex-wrap gap-x-3">
                <strong>{asI18n(entry.title)}</strong>
                {[entry.organization, entry.place, entry.dates]
                  .filter(Boolean)
                  .map((text, part) => (
                    <span key={part}>{asI18n(text)}</span>
                  ))}
              </p>
              <Paragraphs items={entry.text} />
              <Bullets items={entry.bullets} />
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}

function Check({ title, items }: { title: I18nString; items: string[] }) {
  if (!items.length) return null
  return (
    <div className="space-y-1 rounded-lg border border-destructive p-3">
      <h2 className="font-medium">{title}</h2>
      <Bullets items={items} />
    </div>
  )
}

function Review({ reading }: { reading: Reading }) {
  const id = useId()
  const yes = useAnswer(approve)
  const no = useAnswer(readAgain)
  const { review, revision } = reading
  // It outlasts a reload. Another reading gets another note.
  const { draft, edit, saved } = useDraft<{ note: string }>('resume-note:' + revision)
  const note = draft?.note ?? ''
  if (!review) return null
  const failed = yes.error ?? no.error
  const busy = yes.isPending || no.isPending || yes.isSuccess
  return (
    <>
      <p>{m.resume__reviewIntro()}</p>
      <Check title={m.resume__unmatched()} items={review.unmatched} />
      <Check title={m.resume__leftOut()} items={review.leftOut} />
      <Copy resume={review.resume} />
      <Button disabled={busy} onClick={() => yes.mutate(revision)}>
        {m.resume__approve()}
      </Button>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          no.mutate(note.trim(), { onSuccess: () => saved({ note }) })
        }}
      >
        <Label htmlFor={id}>{m.resume__note()}</Label>
        <Textarea
          id={id}
          rows={2}
          maxLength={2000}
          value={note}
          onChange={(event) => edit({ note: event.target.value })}
        />
        <Button type="submit" variant="outline" size="sm" disabled={busy || !note.trim()}>
          {m.resume__again()}
        </Button>
      </form>
      {failed && <p role="alert">{problem(failed, m.setup__failed())}</p>}
    </>
  )
}

/** Where the saved main résumé is on its way into the editor, and the person's check of it. */
export function ResumeReview() {
  const { data } = useResumeReading()
  const again = useAnswer(readAgain)
  if (!data || data.state === 'none' || data.state === 'ready') return null
  const { state } = data
  return (
    <section
      aria-labelledby="resume-review"
      className="mx-auto my-6 w-full max-w-3xl space-y-3 rounded-xl border bg-background p-4 text-sm shadow-sm wrap-anywhere"
    >
      <h1 id="resume-review" className="text-base font-semibold">
        {state === 'review' ? m.resume__reviewTitle() : m.setup__resume()}
      </h1>
      {state === 'review' && <Review key={data.revision} reading={data} />}
      {state === 'reading' && <p role="status">{m.resume__reading()}</p>}
      {state === 'unread' && <p>{m.resume__unread()}</p>}
      {state === 'failed' && (
        <>
          <p role="alert">{m.resume__failed()}</p>
          {data.problem && <p>{asI18n(data.problem)}</p>}
        </>
      )}
      {state === 'no_text' && (
        <>
          <p role="alert">{m.resume__noText()}</p>
          <Button asChild size="sm">
            <Link to="/app">{m.resume__replace()}</Link>
          </Button>
        </>
      )}
      {(state === 'unread' || state === 'failed') && (
        <Button size="sm" disabled={again.isPending} onClick={() => again.mutate(undefined)}>
          {state === 'unread' ? m.resume__start() : m.resume__again()}
        </Button>
      )}
      {again.isError && <p role="alert">{problem(again.error, m.setup__failed())}</p>}
    </section>
  )
}
