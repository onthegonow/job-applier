import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { Equal } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Item, ItemContent } from '@project/blocks/ui/item'
import { Label } from '@project/blocks/ui/label'
import { asI18n, m } from '@/i18n/messages'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { useDraft } from '@/lib/draft'
import { onboardingKey } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'
import { byWeight, place, step, tie } from '@/lib/priorities'
import { orderWeights } from '../../../../../packages/functions/src/job-applier/ranking-weights'
import {
  factors,
  type Factor,
  type Ranking as Order,
} from '../../../../../packages/functions/src/job-applier/search-priorities.schemas'
import { RankRow } from './RankRow'
import { SaveBar } from './SaveBar'

const read = () => desktop.post('/search/priorities/read', {})
type View = Awaited<ReturnType<typeof read>>
const queryKey = ['search-priorities']

const names: Record<Factor, () => I18nString> = {
  location: () => m.targets__factorLocation(),
  role: () => m.targets__factorRole(),
  experienceFit: () => m.targets__factorExperience(),
  salary: () => m.targets__factorSalary(),
  industry: () => m.targets__factorIndustry(),
}

/** What is saved. Before that all count the same, so nothing is ranked for the person. */
const savedOrder = ({ ranking, weights }: View): Order =>
  ranking ?? (weights ? byWeight(factors, weights) : { order: [[...factors]], doesNotMatter: [] })

/** What matters most in a job: the five factors in the person's order. */
export function Ranking() {
  const id = useId()
  const client = useQueryClient()
  const { data, isError, refetch } = useQuery({
    queryKey,
    queryFn: read,
    // The person can rank them in the main chat, too.
    refetchInterval: 5000,
  })
  const { draft: unsaved, edit, saved } = useDraft<Order>('ranking')
  const [said, say] = useState<I18nString>()
  const root = useRef<HTMLDivElement>(null)
  const focus = useRef<string>(undefined)
  useLayoutEffect(() => {
    const wanted = focus.current
    if (!wanted) return
    focus.current = undefined
    for (const element of root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])
      if (element.dataset.focus === wanted) return element.focus()
  })
  const save = useMutation({
    mutationFn: ({ order, doesNotMatter }: Order) =>
      desktop.post('/search/priorities/save', { ranking: order, doesNotMatter }),
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: (view, sent) => {
      client.setQueryData<View>(queryKey, view)
      saved(sent)
      void client.invalidateQueries({ queryKey: onboardingKey })
      void client.invalidateQueries({ queryKey: ['tracker'] })
      void client.invalidateQueries({ queryKey: ['setup'] })
    },
  })
  usePendingEdit(!!unsaved)
  if (!data)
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
  const { order, doesNotMatter } = { ...savedOrder(data), ...unsaved }
  const weights = (unsaved ? orderWeights(order) : data.weights) ?? orderWeights(order)!
  const flat = order.flat()
  const change = (factor: Factor, next: Order['order'], part: string) => {
    focus.current = factor + part
    edit({ order: next, doesNotMatter })
    say(
      m.targets__ranked({
        name: names[factor](),
        percent: orderWeights(next)![factor],
      }),
    )
  }
  const row = (factor: Factor, i: number) => {
    const name = names[factor]()
    const at = order.findIndex((group) => group.includes(factor))
    const inside = order[at].indexOf(factor)
    const alone = order[at].length === 1
    const tied = inside > 0
    const label = m.targets__tie({ name })
    const able = i > 0
    const preference = data.preferences[factor]
    return (
      <RankRow
        key={factor}
        id={factor}
        name={name}
        position={i + 1}
        rank={order.slice(0, at).flat().length + 1}
        count={flat.length}
        top={at === 0 && order.length > 1}
        up={at > 0 || !alone}
        down={at < order.length - 1 || !alone}
        onMove={(to) => change(factor, place(order, factor, to - 1), ':handle')}
        onStep={(by, part) => change(factor, step(order, factor, by), part)}
        actions={
          <Button
            type="button"
            size="icon-xs"
            variant={tied ? 'secondary' : 'ghost'}
            title={label}
            aria-label={label}
            aria-pressed={tied}
            aria-disabled={!able}
            data-focus={factor + ':tie'}
            onClick={() => able && change(factor, tie(order, factor), ':tie')}
          >
            <Equal />
          </Button>
        }
      >
        <div className="flex items-start gap-2">
          <Checkbox
            id={id + factor}
            data-focus={factor + ':check'}
            checked
            // One has to count, or no job could be ranked.
            disabled={flat.length === 1}
            onCheckedChange={() => {
              focus.current = factor + ':check'
              say(m.targets__ignored({ name }))
              edit({
                order: order
                  .map((group) => group.filter((each) => each !== factor))
                  .filter((group) => group.length),
                doesNotMatter: [...doesNotMatter, factor],
              })
            }}
          />
          <Label htmlFor={id + factor} className="min-w-0 flex-1 wrap-break-word">
            {name}
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <div aria-hidden className="flex h-1 flex-1 gap-px overflow-hidden rounded-full bg-muted">
            <div className="stats-segment bg-primary" data-share={weights[factor]} />
            <div className="stats-segment" data-share={100 - weights[factor]} />
          </div>
          <span className="w-9 text-end text-sm tabular-nums">
            {m.targets__percent({ percent: weights[factor] })}
          </span>
        </div>
        {preference && (
          <p className="text-sm text-muted-foreground wrap-anywhere">{asI18n(preference)}</p>
        )}
      </RankRow>
    )
  }
  return (
    <div ref={root} className="space-y-6">
      <div className="space-y-1 text-sm text-pretty">
        <p>{m.targets__rankIntro()}</p>
        <p className="text-muted-foreground">{m.targets__rankLists()}</p>
        <p className="text-muted-foreground">{m.targets__rankTies()}</p>
      </div>
      <ol aria-label={m.targets__rankOrder()} className="border-t">
        {flat.map(row)}
      </ol>
      {doesNotMatter.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm text-muted-foreground">{m.targets__rankIgnored()}</h3>
          <ul>
            {doesNotMatter.map((factor) => (
              <Item key={factor} asChild size="row">
                <li>
                  <Checkbox
                    id={id + factor}
                    data-focus={factor + ':check'}
                    checked={false}
                    onCheckedChange={() => {
                      focus.current = factor + ':check'
                      const next = [...order, [factor]]
                      say(
                        m.targets__ranked({
                          name: names[factor](),
                          percent: orderWeights(next)![factor],
                        }),
                      )
                      edit({
                        order: next,
                        doesNotMatter: doesNotMatter.filter((each) => each !== factor),
                      })
                    }}
                  />
                  <ItemContent className="min-w-0">
                    <Label htmlFor={id + factor}>{names[factor]()}</Label>
                  </ItemContent>
                </li>
              </Item>
            ))}
          </ul>
        </div>
      )}
      <p role="status" className="sr-only">
        {said}
      </p>
      <SaveBar
        dirty={!!unsaved}
        saved={data.saved}
        unconfirmed={data.saved ? undefined : m.targets__rankUnranked()}
        pending={save.isPending}
        onSave={() => save.mutate({ order, doesNotMatter })}
        onUndo={() => {
          if (unsaved) saved(unsaved)
          save.reset()
        }}
      >
        <p>{m.targets__rankUnsaved()}</p>
      </SaveBar>
      {save.isError && (
        <p role="alert" className="text-sm">
          {whatFailed(save.error, m.targets__saveFailed())}
        </p>
      )}
    </div>
  )
}
