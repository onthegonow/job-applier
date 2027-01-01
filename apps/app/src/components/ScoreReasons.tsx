import { useId } from 'react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Popover, PopoverContent, PopoverTrigger } from '@project/blocks/ui/popover'
import { cn } from '@project/blocks/lib/utils'
import type { I18nString } from '@pikku/react'
import { Link } from '@tanstack/react-router'
import { asI18n, m } from '@/i18n/messages'
import { factorNames, useRanking } from '@/lib/onboarding'
import { byWeight } from '@/lib/priorities'
import { jobName, useChange, type Job, type TrackerData } from '@/lib/tracker'
import {
  enoughFacts,
  type StayingFact,
} from '../../../../packages/functions/src/scoring/staying.schemas'
import {
  factors,
  type ChangeCause,
} from '../../../../packages/functions/src/job-applier/search-priorities.schemas'

export function band(score: number | null) {
  if (score === null) return 'bg-muted text-muted-foreground'
  if (score >= 70) return 'bg-score-high text-score-ink'
  if (score >= 60) return 'bg-score-good text-score-ink'
  if (score >= 50) return 'bg-score-fair text-score-ink'
  return 'bg-score-low text-score-ink'
}

type Tracks = TrackerData['tracks']
type Triage = NonNullable<Job['triage']>

const causes: Record<ChangeCause, () => I18nString> = {
  facts: () => m.score__causeFacts(),
  moved: () => m.score__causeMoved(),
  tracks: () => m.score__causeTracks(),
  wants: () => m.score__causeWants(),
  resume: () => m.score__causeResume(),
  weights: () => m.score__causeWeights(),
  order: () => m.score__causeOrder(),
  choice: () => m.score__causeChoice(),
}

export const trackName = (tracks: Tracks, id: string | null) => {
  const name = tracks.find(({ trackId }) => trackId === id)?.name
  return name ? asI18n(name) : m.tracks__other()
}

const shown = (score: number | null) => score ?? m.score__unknown()

/** What last changed the score, and which of its parts moved. */
function WhatChanged({ before, causes: why, factors: moved }: NonNullable<Triage['change']>) {
  return (
    <div className="space-y-1 border-t pt-3">
      <p>
        {m.score__was({ score: shown(before) })} {why.map((cause) => causes[cause]()).join(' ')}
      </p>
      {moved.length > 0 && (
        <p className="text-muted-foreground">
          {moved
            .map(({ factor, before: from, after }) =>
              m.score__moved({
                name: factorNames[factor](),
                before: shown(from),
                after: shown(after),
              }),
            )
            .join(', ')}
        </p>
      )}
    </div>
  )
}

const kinds: Record<StayingFact['kind'], () => I18nString> = {
  team: () => m.score__factTeam(),
  budget: () => m.score__factBudget(),
  reportsTo: () => m.score__factReportsTo(),
  level: () => m.score__factLevel(),
  size: () => m.score__factSize(),
  funding: () => m.score__factFunding(),
  sells: () => m.score__factSells(),
}

/** What says how long the role and the employer are likely to last, in their own words. */
function StayingFacts({ facts, role, business }: NonNullable<Triage['staying']>) {
  return (
    <>
      {role && <p>{asI18n(role)}</p>}
      {business && <p>{asI18n(business)}</p>}
      {facts.length > 0 && (
        <ul className="list-disc ps-4">
          {facts.map(({ kind, quote, from }) => (
            <li key={quote}>
              {from === 'posting'
                ? m.score__fromPosting({ kind: kinds[kind](), quote })
                : m.score__fromEmployer({ kind: kinds[kind](), quote })}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

const auto = 'auto'
const other = 'other'

/** The track of a job with the reason for it, and the way to move the job. */
function TrackOf({ job, tracks }: { job: Job; tracks: Tracks }) {
  const id = useId()
  const edit = useChange()
  const { track, reason, also, chosen } = job.standing
  return (
    <div className="space-y-1.5 border-t pt-3">
      <Label htmlFor={id}>{m.tracks__track()}</Label>
      <NativeSelect
        id={id}
        size="sm"
        value={chosen ? (track ?? other) : auto}
        disabled={edit.isPending}
        onChange={({ currentTarget: { value } }) =>
          edit.mutate({
            jobId: job.id,
            version: job.version,
            patch: { trackChoice: value === auto ? '' : value === other ? null : value },
          })
        }
      >
        <NativeSelectOption value={auto}>
          {chosen ? m.tracks__letApp() : m.tracks__byApp({ name: trackName(tracks, track) })}
        </NativeSelectOption>
        {tracks.map(({ trackId, name }) => (
          <NativeSelectOption key={trackId} value={trackId}>
            {asI18n(name)}
          </NativeSelectOption>
        ))}
        <NativeSelectOption value={other}>{m.tracks__other()}</NativeSelectOption>
      </NativeSelect>
      {reason && <p className="text-muted-foreground wrap-anywhere">{asI18n(reason)}</p>}
      {also && <p>{m.tracks__also({ name: trackName(tracks, also) })}</p>}
      {edit.isError && <p role="alert">{m.flow__error()}</p>}
    </div>
  )
}

function Reasons({ job, triage, tracks }: { job: Job; triage: Triage; tracks: Tracks }) {
  const { data, isPending } = useRanking()
  const weights = data?.weights
  const { place, of, track } = job.standing
  const { staying, onsite, learned } = triage
  const few = !!staying?.facts.length && staying.facts.length < enoughFacts
  // In their order from the start, so that none moves while it is read.
  if (isPending) return m.job__loading()
  return (
    <div className="space-y-3 text-sm">
      {place !== null && (
        <p className="font-medium">
          {tracks.length
            ? m.score__placeIn({ place, count: of, track: trackName(tracks, track) })
            : m.score__place({ place, count: of })}
        </p>
      )}
      <dl className="space-y-3">
        {(weights ? byWeight(factors, weights) : factors).map((factor) => {
          const { score, reason } = triage.factors[factor]
          const weight = weights?.[factor]
          return (
            <div key={factor} className={cn(weight === 0 && 'text-muted-foreground')}>
              <dt className="flex items-baseline gap-2">
                <span className="font-medium">{factorNames[factor]()}</span>
                {weight !== undefined && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {weight ? m.score__counts({ percent: weight }) : m.score__countsNot()}
                  </span>
                )}
                {factor === 'stayingPower' && few && (
                  <Badge variant="outline">{m.score__fewFacts()}</Badge>
                )}
                <span className="ms-auto font-medium tabular-nums">{shown(score)}</span>
              </dt>
              <dd className="space-y-1 wrap-anywhere text-muted-foreground">
                <p>{reason ? asI18n(reason) : m.score__unread()}</p>
                {factor === 'location' && onsite && <p>{m.score__onsite({ quote: onsite })}</p>}
                {learned
                  .filter((sentence) => sentence.factor === factor)
                  .map(({ ruleId, text }) => (
                    <p key={ruleId} className="flex flex-wrap gap-x-2">
                      {m.score__learned({ text })}
                      <Button asChild size="inline" variant="link">
                        <Link to="/app/rules" search={{ focus: 'rule:' + ruleId }}>
                          {m.score__change()}
                        </Link>
                      </Button>
                    </p>
                  ))}
                {factor === 'stayingPower' && staying && <StayingFacts {...staying} />}
                {factor === 'stayingPower' && few && !!weight && <p>{m.score__countsLess()}</p>}
              </dd>
            </div>
          )
        })}
      </dl>
      {triage.change && <WhatChanged {...triage.change} />}
      {tracks.length > 0 && <TrackOf job={job} tracks={tracks} />}
    </div>
  )
}

/** The score of a job and its place in its track. It opens what the score is made of. */
export function Score({ job, tracks }: { job: Job; tracks: Tracks }) {
  const { score, preliminary, triage, standing } = job
  const number = (
    <strong
      className={cn(
        'inline-flex min-w-14 justify-center rounded-md px-2 py-1 font-semibold tabular-nums',
        band(score),
      )}
    >
      {preliminary && '~'}
      {score ?? '—'}
    </strong>
  )
  // An estimate has no reasons yet.
  if (!triage) return number
  const before = triage.change?.before
  const by = before == null || score === null ? 0 : Math.round((score - before) * 10) / 10
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="cell" variant="ghost">
          <span className="sr-only">{m.score__why({ title: jobName(job) })}</span>
          <span className="flex flex-wrap items-center gap-1">
            {number}
            {by !== 0 && (
              <Badge variant="outline">
                {by > 0 ? m.score__up({ by }) : m.score__down({ by: -by })}
              </Badge>
            )}
            {tracks.length > 0 && standing.place !== null && (
              <span className="basis-full text-xs font-normal text-muted-foreground tabular-nums">
                {m.score__place({ place: standing.place, count: standing.of })}
              </span>
            )}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        aria-label={m.score__why({ title: jobName(job) })}
        className="max-h-(--radix-popover-content-available-height) overflow-y-auto"
      >
        <Reasons job={job} triage={triage} tracks={tracks} />
      </PopoverContent>
    </Popover>
  )
}
