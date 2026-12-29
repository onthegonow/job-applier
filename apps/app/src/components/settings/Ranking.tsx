import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { Minus, Plus } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Label } from '@project/blocks/ui/label'
import { asI18n, m } from '@/i18n/messages'
import { byField, useAutosave } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { readDraft, writeDraft } from '@/lib/draft'
import { onboardingKey, targetsKey, useSearchTargets } from '@/lib/onboarding'
import { byWeight, moveWeight, rankOf } from '@/lib/priorities'
import {
  factors,
  maxWeight,
  type Factor,
  type Weights,
} from '../../../../../packages/functions/src/job-applier/search-priorities.schemas'
import { RankRow } from './RankRow'
import { SaveState } from './SaveState'

const read = () => desktop.post('/search/priorities/read', {})
type View = Awaited<ReturnType<typeof read>>
const queryKey = ['search-priorities']

/** What one press adds or takes. */
const press = 5
/** What a factor weighs that had no number before. */
const usual = 20
/** Before anything is saved all count the same, so nothing is ranked for the person. */
const equal = Object.fromEntries(factors.map((factor) => [factor, usual])) as Weights
const savedWeights = ({ weights }: View) => weights ?? equal
const counting = (weights: Weights) => factors.filter((factor) => weights[factor] > 0)

const merge = (base: Weights, mine: Weights, theirs: Weights) => {
  const both = byField(base, mine, theirs)
  return counting(both).length ? both : mine
}

/** The last number of each factor that was unticked, for when it is ticked again. */
const before = 'ranking-before'
const lastWeights = () => (readDraft(before) ?? {}) as Partial<Weights>

const names: Record<Factor, () => I18nString> = {
  location: () => m.targets__factorLocation(),
  role: () => m.targets__factorRole(),
  experienceFit: () => m.targets__factorExperience(),
  salary: () => m.targets__factorSalary(),
  industry: () => m.targets__factorIndustry(),
}

/** What matters most in a job: how much each of the five factors counts. */
export function Ranking() {
  const id = useId()
  const client = useQueryClient()
  const { data, isError, refetch } = useQuery({
    queryKey,
    queryFn: read,
    // The person can rank them in the main chat, too.
    refetchInterval: 5000,
  })
  const targets = useSearchTargets().data
  const { now, change, confirm, ...state } = useAutosave<Weights, View>({
    name: 'ranking-weights',
    queryKey,
    view: data,
    read,
    saved: savedWeights,
    merge,
    send: (weights, { updatedAt }) =>
      desktop.post('/search/priorities/save', { weights, updatedAt: updatedAt ?? undefined }),
    onSaved: () => {
      for (const key of [onboardingKey, targetsKey, ['tracker'], ['setup']])
        void client.invalidateQueries({ queryKey: key })
    },
    // The first number that changes is no ranking of all five yet.
    hold: !data?.saved,
  })
  const [said, say] = useState<I18nString>()
  // While the pointer or the focus is in the list, no row moves away from under it.
  const [held, hold] = useState<Factor[]>()
  const inside = useRef({ pointer: false, focus: false })
  const root = useRef<HTMLOListElement>(null)
  const focus = useRef<string>(undefined)
  useLayoutEffect(() => {
    const wanted = focus.current
    if (!wanted) return
    focus.current = undefined
    for (const element of root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])
      if (element.dataset.focus === wanted) return element.focus()
  })
  if (!data || !now)
    return isError ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        {m.targets__unreadable()}
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          {m.job__retry()}
        </Button>
      </div>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        {m.targets__loading()}
      </p>
    )
  const list = held ?? byWeight(factors, now)
  const enter = (by: 'pointer' | 'focus') => {
    inside.current[by] = true
    hold((order) => order ?? list)
  }
  const leave = (by: 'pointer' | 'focus') => {
    inside.current[by] = false
    if (!inside.current.pointer && !inside.current.focus) hold(undefined)
  }
  const counts = counting(now)
  const set = (factor: Factor, weight: number, quick: boolean) => {
    const name = names[factor]()
    // Presses down to 0 end at a few percent, so the saved number is the one to keep.
    if (!weight)
      writeDraft(before, { ...lastWeights(), [factor]: data.weights?.[factor] || now[factor] })
    say(weight ? m.targets__ranked({ name, percent: weight }) : m.targets__ignored({ name }))
    change({ ...now, [factor]: weight }, { quick })
  }
  const row = (factor: Factor, i: number) => {
    const name = names[factor]()
    const weight = now[factor]
    // One has to count, or no job could be ranked.
    const only = counts.length === 1 && weight > 0
    const rank = rankOf(factors, now, factor)
    const preference = data.preferences[factor]
    const goTo = (to: number) => {
      if (to < 0 || to >= list.length) return
      const moved = moveWeight(list, now, i, to)
      focus.current = factor + ':handle'
      hold(moved.order)
      const percent = moved.weights[factor]
      say(percent ? m.targets__ranked({ name, percent }) : m.targets__ignored({ name }))
      change(moved.weights, { quick: true })
    }
    // Never disabled, only marked so: a disabled button would lose the focus at 0.
    const button = (by: -1 | 1) => {
      const label = by < 0 ? m.targets__less({ name }) : m.targets__more({ name })
      const next = Math.min(maxWeight, Math.max(0, weight + by * press))
      const able = next !== weight && !(only && !next)
      return (
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          title={label}
          aria-label={label}
          aria-disabled={!able}
          onClick={() => able && set(factor, next, true)}
        >
          {by < 0 ? <Minus /> : <Plus />}
        </Button>
      )
    }
    return (
      <RankRow
        key={factor}
        id={factor}
        name={name}
        position={i + 1}
        rank={rank}
        count={list.length}
        top={rank === 1 && counts.some((each) => now[each] < weight)}
        onMove={(to) => goTo(to - 1)}
        onStep={(by) => goTo(i + by)}
        steps={
          <div className="flex gap-1">
            {button(-1)}
            {button(1)}
          </div>
        }
      >
        <div className="flex items-start gap-2">
          <Checkbox
            id={id + factor}
            checked={weight > 0}
            disabled={only}
            onCheckedChange={(on) =>
              set(factor, on === true ? lastWeights()[factor] || usual : 0, false)
            }
          />
          <Label htmlFor={id + factor} className="min-w-0 flex-1 wrap-break-word">
            {name}
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <div aria-hidden className="flex h-1 flex-1 gap-px overflow-hidden rounded-full bg-muted">
            <div className="stats-segment bg-primary" data-share={Math.min(100, weight)} />
            <div className="stats-segment" data-share={Math.max(0, 100 - weight)} />
          </div>
          <span className="w-12 text-end text-sm tabular-nums">
            {m.targets__percent({ percent: weight })}
          </span>
        </div>
        {preference && (
          <p className="text-sm text-muted-foreground wrap-anywhere">{asI18n(preference)}</p>
        )}
      </RankRow>
    )
  }
  return (
    <div className="space-y-6">
      <div className="space-y-1 text-sm text-pretty">
        <p>{m.targets__rankIntro()}</p>
        <p className="text-muted-foreground">{m.targets__rankHow()}</p>
        <p className="text-muted-foreground">{m.targets__rankLists()}</p>
      </div>
      <ol
        ref={root}
        aria-label={m.targets__rankOrder()}
        className="border-t"
        onPointerEnter={() => enter('pointer')}
        onPointerLeave={() => leave('pointer')}
        onFocus={() => enter('focus')}
        onBlur={({ currentTarget, relatedTarget }) =>
          !currentTarget.contains(relatedTarget) && leave('focus')
        }
      >
        {list.map(row)}
      </ol>
      <p role="status" className="sr-only">
        {said}
      </p>
      <SaveState
        {...state}
        saved={data.saved}
        scoring={targets?.scoring}
        first={
          data.saved
            ? undefined
            : { note: m.targets__rankUnranked(), label: m.targets__rankConfirm(), run: confirm }
        }
      />
    </div>
  )
}
