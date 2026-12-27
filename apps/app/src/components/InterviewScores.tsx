import { useId } from 'react'
import type { I18nString } from '@pikku/react'
import { useMutation } from '@tanstack/react-query'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Disclosure } from '@/components/Disclosure'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useRefreshInterviews, type InterviewDetail, type ItemScore } from '@/lib/interviews'
import { problem } from '@/lib/preview'

// What each score means is in the rubric in `packages/functions/src/interviews/scoring.ts`.
const levels = {
  4: { label: m.interview__score4, tone: 'bg-score-high text-score-ink' },
  3: { label: m.interview__score3, tone: 'bg-score-good text-score-ink' },
  2: { label: m.interview__score2, tone: 'bg-score-fair text-score-ink' },
  1: { label: m.interview__score1, tone: 'bg-score-low text-score-ink' },
}

function ScoreBadge({ score }: { score: ItemScore['score'] }) {
  const { label, tone } = levels[score]
  return (
    <Badge variant="secondary" className={tone}>
      {label({ score })}
    </Badge>
  )
}

function Point({ title, children }: { title: I18nString; children: React.ReactNode }) {
  return (
    <div>
      <p className="font-medium">{title}</p>
      {children}
    </div>
  )
}

/** The score beside an answer. The reason and the stronger example open on demand. */
export function AnswerScore({ score }: { score?: ItemScore }) {
  if (!score) return null
  const { example } = score
  return (
    <div className="space-y-1 border-t pt-2">
      <ScoreBadge score={score.score} />
      <Disclosure label={m.interview__scoreWhy()}>
        <div className="space-y-3 pt-1">
          <Point title={m.interview__scoreReason()}>
            <p>{asI18n(score.reason)}</p>
          </Point>
          <Point title={m.interview__scoreMissing()}>
            <p>{asI18n(score.missing)}</p>
          </Point>
          <Point title={m.interview__scoreExample()}>
            {example ? (
              <>
                <p>{asI18n(example.text)}</p>
                <p className="mt-1 text-xs text-muted-foreground">{m.interview__scoreBasis()}</p>
                <ul className="list-disc ps-5 text-xs text-muted-foreground">
                  {example.quotes.map((quote) => (
                    <li key={quote}>{m.interview__quote({ text: quote })}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-muted-foreground">{m.interview__scoreNoExample()}</p>
            )}
          </Point>
          <Point title={m.interview__scorePrepare()}>
            <p>{asI18n(score.prepare)}</p>
          </Point>
        </div>
      </Disclosure>
    </div>
  )
}

/** Where the scoring is, what the scores are for, and the button that asks for them. */
export function ScoringStatus({ interview }: { interview: InterviewDetail }) {
  const refresh = useRefreshInterviews()
  const start = useMutation({
    mutationFn: () => desktop.post('/interviews/score', { interviewId: interview.id }),
    onSuccess: refresh,
  })
  const { state, scores, unscored } = interview.review
  if (state === 'nothing') return null
  const scored = scores.length > 0
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3">
        {state === 'scoring' ? (
          <p role="status" className="text-sm">
            {m.interview__scoring()}
          </p>
        ) : (
          <>
            {state === 'failed' ? (
              <p role="alert" className="text-sm text-destructive">
                {scored ? m.interview__scoringOld() : m.interview__scoringFailed()}
              </p>
            ) : (
              state === 'none' && <p className="text-sm">{m.interview__notScored()}</p>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={start.isPending}
              onClick={() => start.mutate()}
            >
              {scored ? m.interview__scoreAgain() : m.interview__score()}
            </Button>
          </>
        )}
        {start.isError && (
          <p role="alert" className="text-sm text-destructive">
            {problem(start.error, m.interview__scoreNotStarted())}
          </p>
        )}
      </div>
      {scored && <p className="text-sm text-muted-foreground">{m.interview__scoreNote()}</p>}
      {scored && unscored > 0 && (
        <p className="text-sm text-muted-foreground">
          {unscored === 1 ? m.interview__unscoredOne() : m.interview__unscored({ count: unscored })}
        </p>
      )}
    </div>
  )
}

function Part({
  title,
  empty,
  children,
}: {
  title: I18nString
  empty: I18nString
  children: React.ReactNode[]
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      {children.length ? (
        <ul className="space-y-3 text-sm">{children}</ul>
      ) : (
        <p className="text-sm text-muted-foreground">{empty}</p>
      )}
    </section>
  )
}

/** What to do before the next round, each entry tied to the question or requirement behind it. */
export function NextRound({ interview: { items, review } }: { interview: InterviewDetail }) {
  const id = useId()
  const { nextRound, scores } = review
  if (!nextRound) return null
  const text = (itemId: string) => items.find((item) => item.id === itemId)?.text ?? ''
  const from = (itemId: string) => (
    <p className="text-xs text-muted-foreground">{m.interview__nextFrom({ text: text(itemId) })}</p>
  )
  const weak = (itemId: string) => {
    const score = scores.find((each) => each.itemId === itemId)
    const label = text(itemId)
    return (
      <li key={itemId} className="space-y-1 border-s-2 ps-3 wrap-anywhere">
        <p className="font-medium">{asI18n(label)}</p>
        {score ? (
          <>
            <ScoreBadge score={score.score} />
            <p>{asI18n(score.missing)}</p>
          </>
        ) : (
          <p>{m.interview__noAnswer()}</p>
        )}
      </li>
    )
  }
  return (
    <Card variant="panel" role="region" aria-labelledby={id}>
      <div className="space-y-4">
        <h2 id={id} className="text-lg font-semibold">
          {m.interview__next()}
        </h2>
        <div className="grid gap-5 lg:grid-cols-2">
          <Part title={m.interview__nextPrepare()} empty={m.interview__nextNothing()}>
            {nextRound.prepare.map((each) => (
              <li key={each.itemId + each.text} className="border-s-2 ps-3 wrap-anywhere">
                <p>{asI18n(each.text)}</p>
                {from(each.itemId)}
              </li>
            ))}
          </Part>
          <Part title={m.interview__nextFollowUps()} empty={m.interview__nextNothing()}>
            {nextRound.followUps.map((each) => (
              <li key={each.itemId + each.question} className="border-s-2 ps-3 wrap-anywhere">
                <p>{asI18n(each.question)}</p>
                {from(each.itemId)}
              </li>
            ))}
          </Part>
          <Part title={m.interview__nextRework()} empty={m.interview__nextNoRework()}>
            {nextRound.rework.map(weak)}
          </Part>
          <Part title={m.interview__nextUncovered()} empty={m.interview__nextAllCovered()}>
            {nextRound.uncovered.map(weak)}
          </Part>
        </div>
      </div>
    </Card>
  )
}
