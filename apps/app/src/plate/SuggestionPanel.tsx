// What stands above and around the résumé suggestions: the overview, the questions that a fact from
// the person would answer, and how much each edit helps.
import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'
import { Textarea } from '@project/blocks/ui/textarea'
import { Disclosure } from '@/components/Disclosure'
import { GenerateButton, type useResumeGeneration } from '@/components/editor/Generation'
import { asI18n, m } from '@/i18n/messages'
import { useDraft } from '@/lib/draft'
import { problem } from '@/lib/preview'
import { useViewOpen } from '@/lib/views'
import type { Suggestion } from './suggestion'

type Generation = ReturnType<typeof useResumeGeneration>
type Proposal = NonNullable<Generation['state']['result']>
type Question = NonNullable<Proposal['questions']>[number]
type Requirement = { id: string; text: string }
/** Shows a line of the résumé and marks requirements in the list. */
type Show = (field: string, requirementIds: string[]) => void

const levels = {
  high: { label: m.impact__high, badge: 'score-high' },
  medium: { label: m.impact__medium, badge: 'score-good' },
  low: { label: m.impact__low, badge: 'secondary' },
} as const
const statuses = { covered: m.job__covered, partial: m.job__partial, missing: m.job__missing }

/** How much an edit helps and what it changes. Older suggestions and the person's own have none. */
export function Impact({
  impact,
  forPage,
  requirements,
}: {
  impact: Suggestion['impact']
  forPage: Suggestion['forPage']
  requirements: Requirement[]
}) {
  if (!impact) return forPage ? <Badge variant="secondary">{m.impact__forPage()}</Badge> : null
  const { level, before, after, moves, requirementId, more } = impact
  const at = requirements.findIndex(({ id }) => id === requirementId)
  return (
    <span className="flex flex-col items-start gap-1 text-xs">
      <Badge variant={levels[level].badge}>{levels[level].label()}</Badge>
      <span className="font-medium">
        {moves
          ? m.impact__moves({ before: statuses[before](), after: statuses[after]() })
          : before === after
            ? m.impact__still({ status: statuses[after]() })
            : m.impact__supports()}
      </span>
      {at >= 0 && (
        <span className="font-normal text-muted-foreground">
          {m.impact__helps({ number: at + 1, text: requirements[at].text })}
        </span>
      )}
      {!!more && <span className="font-medium">{m.impact__more({ count: more })}</span>}
    </span>
  )
}

/** The edits that help or that the page limit needs, then the polish, which stays closed until it is asked for. */
export function EditGroups<T extends Pick<Suggestion, 'impact' | 'forPage'> & { id: string }>({
  edits,
  selected,
  children,
}: {
  edits: T[]
  selected: string
  children: (edit: T, index: number) => ReactNode
}) {
  const [open, setOpen] = useViewOpen('suggestions:polish', false)
  const all = edits.map((edit, index) => ({ edit, index }))
  const polish = all.filter(({ edit }) => edit.impact === null && !edit.forPage)
  const draw = (group: typeof all) => group.map(({ edit, index }) => children(edit, index))
  return (
    <>
      {draw(all.filter((each) => !polish.includes(each)))}
      {!!polish.length && (
        <Collapsible
          open={open || polish.some(({ edit }) => edit.id === selected)}
          onOpenChange={setOpen}
        >
          <CollapsibleTrigger asChild>
            <Button type="button" className="group" variant="ghost" size="cell">
              <ChevronRight className="size-4 transition-transform group-aria-expanded:rotate-90 rtl:rotate-180" />
              {m.impact__polish({ count: polish.length })}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="grid grid-cols-1 gap-2 pt-2">
              <p className="text-xs text-muted-foreground">{m.impact__polishNote()}</p>
              {draw(polish)}
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}

function OverviewText({ overview }: { overview: NonNullable<Proposal['overview']> }) {
  // Older suggestions have it as one text.
  if (typeof overview === 'string')
    return <p className="whitespace-pre-wrap wrap-anywhere">{asI18n(overview)}</p>
  const part = (title: ReturnType<typeof asI18n>, body: string) => (
    <div className="wrap-anywhere">
      <dt className="text-xs font-medium text-muted-foreground">{title}</dt>
      <dd>{asI18n(body)}</dd>
    </div>
  )
  return (
    <dl className="grid grid-cols-1 gap-2">
      {part(m.ask__issue(), overview.issue)}
      {part(m.ask__fix(), overview.fix)}
    </dl>
  )
}

export function SuggestionSummary({
  generation,
  proposal: { overview, questions = [], eligible },
  requirements,
  fields,
  open,
  locked,
  show,
}: {
  generation: Generation
  proposal: Proposal
  requirements: Requirement[]
  fields: Record<string, string>
  /** Whether suggestions wait for a decision. */
  open: boolean
  locked: boolean
  show: Show
}) {
  const { state, answer } = generation
  // The questions with words in them that are not saved yet. Leaving the field saves them.
  const [typed, setTyped] = useState<string[]>([])
  const answers = state.status.data?.answers ?? []
  const now = answers.filter(({ runId }) => runId === state.runId)
  const earlier = answers.filter(({ runId }) => runId !== state.runId)
  // Suggestions from before the app asked questions have none of this.
  if (overview === undefined && !earlier.length) return null
  return (
    <div className="grid grid-cols-1 gap-4 border-b pb-4 text-sm">
      {eligible && overview && (
        <section className="grid grid-cols-1 gap-2">
          <h2 className="font-semibold">{m.ask__overview()}</h2>
          <OverviewText overview={overview} />
        </section>
      )}
      {!!questions.length && (
        <section className="grid grid-cols-1 gap-3">
          <div className="grid grid-cols-1 gap-1">
            <h2 className="font-semibold">{m.ask__title()}</h2>
            <p className="text-xs text-muted-foreground">{m.ask__intro()}</p>
          </div>
          {questions.map((question) => (
            <Ask
              key={state.runId + question.id}
              runId={state.runId!}
              question={question}
              saved={now.find((each) => each.question === question.id)}
              answer={answer}
              requirements={requirements}
              place={fields[question.field] ?? ''}
              locked={locked}
              show={show}
              onType={(has) =>
                setTyped((all) => [
                  ...all.filter((each) => each !== question.id),
                  ...(has ? [question.id] : []),
                ])
              }
            />
          ))}
          <div className="grid grid-cols-1 justify-items-start gap-2">
            <GenerateButton
              state={state}
              existing
              asks={open}
              disabled={locked || (!now.length && !typed.length)}
              label={m.ask__use()}
            />
            <p role="status" className="text-xs text-muted-foreground">
              {m.ask__answered({ count: now.length, total: questions.length })}
            </p>
          </div>
        </section>
      )}
      {!!earlier.length && (
        <Disclosure label={m.ask__earlier({ count: earlier.length })}>
          <ul className="grid grid-cols-1 gap-3 pt-2">
            {earlier.map(({ runId, question, asked, kind, text }) => (
              <li key={runId + question} className="grid grid-cols-1 justify-items-start gap-1">
                <p className="text-xs text-muted-foreground wrap-anywhere">{asI18n(asked)}</p>
                <p className="whitespace-pre-wrap wrap-anywhere">
                  {kind === 'no' ? m.ask__saidNo() : asI18n(text)}
                </p>
                {!locked && (
                  <Button
                    size="inline"
                    variant="link"
                    aria-label={m.ask__undoLabel({ question: asked })}
                    onClick={() => void answer({ runId, question, kind: 'clear' }).catch(() => {})}
                  >
                    {m.ask__undo()}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  )
}

function Ask({
  runId,
  question: { id, question, helps, example, requirementIds, field },
  saved,
  answer,
  requirements,
  place,
  locked,
  show,
  onType,
}: {
  runId: string
  question: Question
  saved?: { kind: 'fact' | 'no'; text: string }
  answer: Generation['answer']
  requirements: Requirement[]
  place: string
  locked: boolean
  show: Show
  onType: (has: boolean) => void
}) {
  const { draft, edit, saved: kept } = useDraft<{ text: string }>(`answer:${runId}:${id}`)
  const [failed, setFailed] = useState<unknown>()
  const [saving, setSaving] = useState(false)
  // The field starts with a guess to correct. As it stands, or in brackets, a guess is not an answer.
  const start = example && !locked ? m.ask__example({ text: example }) : ''
  const text = draft?.text ?? saved?.text ?? start
  const untouched = !text.trim() || text === start
  const prefix = m.ask__example({ text: '' }).trim()
  const own = (value: string) =>
    (value.trim().startsWith(prefix) ? value.trim().slice(prefix.length) : value).trim()
  const no = saved?.kind === 'no'
  const guessed = (value: string) => /\[[^\]]+\]/.test(value)
  function type(value: string) {
    edit({ text: value })
    onType(value !== start && !!own(value) && !guessed(value))
  }
  async function save(kind: 'fact' | 'no' | 'clear') {
    setFailed(undefined)
    setSaving(true)
    try {
      await answer({ runId, question: id, kind, ...(kind === 'fact' && { text: own(text) }) })
      kept({ text })
    } catch (error) {
      setFailed(error)
    } finally {
      setSaving(false)
    }
  }
  function leave() {
    if (draft?.text === undefined) return
    if (text === start || own(text) === (saved?.text ?? '')) kept({ text })
    else if (!guessed(text)) void save(own(text) ? 'fact' : 'clear')
  }
  return (
    <div
      role="group"
      aria-label={asI18n(question)}
      className="grid grid-cols-1 gap-2 rounded-md border p-3"
    >
      <p className="font-medium wrap-anywhere">{asI18n(question)}</p>
      <p className="text-xs text-muted-foreground wrap-anywhere">{asI18n(helps)}</p>
      <Button size="cell" variant="ghost" onClick={() => show(field, requirementIds)}>
        <span className="grid grid-cols-1 gap-1 text-xs font-normal">
          <span className="flex flex-wrap gap-1">
            {requirementIds.map((each) => (
              <span key={each} className="rounded bg-muted px-1.5 py-0.5">
                {m.changes__requirement({
                  number: requirements.findIndex((r) => r.id === each) + 1,
                })}
              </span>
            ))}
          </span>
          {place && <span className="line-clamp-2 underline">{m.ask__place({ text: place })}</span>}
        </span>
      </Button>
      {no ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status">{m.ask__noted()}</p>
          {!locked && (
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => void save('clear')}
            >
              {m.ask__undo()}
            </Button>
          )}
        </div>
      ) : (
        <>
          <Textarea
            aria-label={m.ask__answer({ question })}
            placeholder={m.ask__placeholder()}
            value={text}
            maxLength={2000}
            disabled={locked}
            onChange={(event) => type(event.target.value)}
            onBlur={leave}
          />
          <div className="flex flex-wrap items-center gap-2">
            {untouched && (
              <Button
                size="sm"
                variant="outline"
                disabled={locked || saving}
                onClick={() => void save('no')}
              >
                {m.ask__no()}
              </Button>
            )}
            <span role="status" className="text-xs text-muted-foreground">
              {saving
                ? m.job__saving()
                : text && text === start
                  ? m.ask__guess()
                  : guessed(text)
                    ? m.ask__brackets()
                    : saved && draft?.text === undefined && m.job__saved()}
            </span>
          </div>
        </>
      )}
      {failed !== undefined && (
        <p role="alert" className="text-destructive">
          {problem(failed as Error, m.ask__failed())}
        </p>
      )}
    </div>
  )
}
