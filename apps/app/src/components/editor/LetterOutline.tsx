import { Disclosure } from '@/components/Disclosure'
import { useGeneration, ReviewReport } from './Generation'
import { useId, useState } from 'react'
import {
  useQuery,
  useMutation,
  useQueryClient,
  useIsMutating,
  type QueryKey,
} from '@tanstack/react-query'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Card, CardContent } from '@project/blocks/ui/card'
import { Textarea } from '@project/blocks/ui/textarea'
import { m, asI18n } from '@/i18n/messages'
import { SaveState } from '@/components/settings/SaveState'
import { alike, useAutosave, useTyped } from '@/lib/autosave'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { whatFailed } from '@/lib/preview'

type Region = 'EU' | 'US'
const read = (id: string, region: Region) => desktop.post('/editor/outline/read', { id, region })
type Plan = Awaited<ReturnType<typeof read>>
type Sections = Plan['defaults']
type Scope = 'default' | 'job'
type Outline = { sections: Sections }

/** The order and each instruction change on their own. */
function merge(base: Outline, mine: Outline, theirs: Outline): Outline {
  const keys = ({ sections }: Outline) => sections.map(({ key }) => key)
  const text = ({ sections }: Outline, key: string) =>
    sections.find((section) => section.key === key)?.instruction ?? ''
  const order = alike(keys(base), keys(mine)) ? theirs : mine
  return {
    sections: order.sections.map(({ key }) => ({
      key,
      instruction: text(alike(text(base, key), text(mine, key)) ? theirs : mine, key),
    })),
  }
}

/** One of the two outlines, which saves itself. */
function useOutline(
  id: string,
  region: Region | undefined,
  queryKey: QueryKey,
  view: Plan | undefined,
  scope: Scope,
) {
  const client = useQueryClient()
  // The default is the same one from every job.
  const name = 'outline:' + (scope === 'default' ? scope : id)
  const { now, change, flush, ...saving } = useAutosave<Outline, Plan>({
    name,
    queryKey,
    view,
    read: () => read(id, region!),
    saved: (plan) => ({
      sections: (scope === 'default' ? plan.defaults : plan.sections).map(
        ({ key, instruction }) => ({ key, instruction }),
      ),
    }),
    merge,
    send: ({ sections }, { revision }) =>
      desktop.post('/editor/outline/save', { id, region: region!, scope, revision, sections }),
    // The other views read it when they are next opened. This one has the answer already.
    onSaved: () =>
      void client.invalidateQueries({
        predicate: ({ queryKey: [first, ...rest] }) =>
          first === 'outline' && !alike([first, ...rest], queryKey),
        refetchType: 'none',
      }),
  })
  const typed = useTyped<Sections[number]['key']>(
    name + ':text',
    (key, text) => {
      const instruction = text.trim()
      if (!instruction) return m.targets__needsText()
      change(({ sections }) => ({
        sections: sections.map((each) => (each.key === key ? { key, instruction } : each)),
      }))
    },
    { ready: !!now },
  )
  return {
    sections: now?.sections ?? [],
    move: (from: number, to: number) =>
      change(({ sections }) => {
        const next = sections.slice()
        next.splice(to, 0, ...next.splice(from, 1))
        return { sections: next }
      }),
    typed,
    saving,
    settle: () => {
      typed.settle()
      return flush()
    },
  }
}

export function useLetterOutline(
  id: string,
  region: Region | undefined,
  version: string | undefined,
  existing: boolean,
) {
  const client = useQueryClient()
  const key = ['outline', id, region, 'letter', existing]
  const [scope, choose] = useState<Scope>('job')
  const query = useQuery({
    queryKey: key,
    queryFn: () => read(id, region!),
    enabled: !!region && !!version,
    retry: false,
  })
  const plan = query.data
  const outlines = {
    default: useOutline(id, region, key, plan, 'default'),
    job: useOutline(id, region, key, plan, 'job'),
  }
  // A letter is written from what is on screen, so both outlines are saved first.
  const settle = async () => {
    await outlines.default.settle()
    return outlines.job.settle()
  }
  const generation = useGeneration(id, region, 'letter', version, query, settle)
  const rankPending = useIsMutating({ mutationKey: ['rank', id] }) > 0
  const inherit = useMutation({
    mutationFn: async () => {
      const { revision, defaults } = await settle()
      return desktop.post('/editor/outline/save', {
        id,
        region: region!,
        scope: 'inherit',
        revision,
        sections: defaults,
      })
    },
    onSuccess: (result) => {
      client.setQueryData(key, result)
      void client.invalidateQueries({ queryKey: ['outline'] })
    },
  })
  const busy = inherit.isPending || generation.generate.isPending || rankPending
  usePendingEdit(busy)
  return {
    scope,
    choose,
    plan,
    outline: outlines[scope],
    inherit,
    busy: busy || generation.locked,
    generation,
    query,
  }
}

export function LetterOutline({
  state,
  version,
}: {
  state: ReturnType<typeof useLetterOutline>
  version: string
}) {
  const field = useId()
  const { scope, choose, plan, outline, inherit, busy, generation, query } = state
  const { sections, move, typed, saving } = outline
  if (!plan)
    return query.isError ? (
      <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
    ) : (
      <p>{m.job__loading()}</p>
    )
  return (
    <div className="space-y-4 p-4 text-sm lg:p-6">
      <div className="flex flex-wrap items-center gap-2">
        {(['job', 'default'] as const).map((s) => (
          <Button
            key={s}
            size="sm"
            disabled={busy}
            aria-pressed={scope === s}
            variant={s === scope ? 'secondary' : 'ghost'}
            onClick={() => choose(s)}
          >
            {m[`outline__${s}`]()}
          </Button>
        ))}
        {scope === 'job' && plan.custom && (
          <Button size="sm" disabled={busy} variant="outline" onClick={() => inherit.mutate()}>
            {m.outline__inherit()}
          </Button>
        )}
      </div>
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>
          {scope === 'default'
            ? m.outline__edit()
            : plan.custom
              ? m.outline__custom()
              : m.outline__linked()}
        </p>
        <p>{m.outline__aim()}</p>
        <p>{m.outline__review()}</p>
      </div>
      {scope === 'default' && <p className="text-xs">{m.outline__jobOnly()}</p>}
      {scope === 'job' && !plan.sections.some((s) => s.criteria.length > 0) && (
        <p role="alert">{m.outline__empty()}</p>
      )}
      {inherit.isError && <p role="alert">{whatFailed(inherit.error, m.outline__error())}</p>}
      <SaveState {...saving} saved={scope === 'default' || plan.custom} />
      {scope === 'job' && <ReviewReport state={generation} version={version} />}
      {sections.map(({ key, instruction }, i) => {
        const link = scope === 'job' ? plan.sections.find((s) => s.key === key) : undefined
        const name = m[`outline__${key}`]()
        const problem = typed.problems[key]
        return (
          <Card key={key}>
            <CardContent layout="stack">
              <div className="flex items-center gap-1">
                <h3 className="me-auto font-medium">
                  {i + 1} · {name}
                </h3>
                {i > 0 && (
                  <>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={m.outline__up({ name })}
                      disabled={i === 1 || busy}
                      onClick={() => move(i, i - 1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={m.outline__down({ name })}
                      disabled={i === sections.length - 1 || busy}
                      onClick={() => move(i, i + 1)}
                    >
                      <ArrowDown />
                    </Button>
                  </>
                )}
              </div>
              <Textarea
                className="min-h-16"
                disabled={busy}
                aria-label={name}
                aria-invalid={!!problem}
                aria-describedby={problem && field + key}
                value={typed.text(key, instruction)}
                maxLength={900}
                onChange={(event) => typed.type(key, event.target.value)}
                onBlur={() => typed.leave(key)}
              />
              {problem && (
                <p id={field + key} role="alert" className="text-destructive">
                  {problem}
                </p>
              )}
              {link && link.criteria.length > 0 && (
                <div className="space-y-1 text-xs">
                  <h4 className="font-medium text-muted-foreground">{m.outline__criteria()}</h4>
                  {link.criteria.map((c) => (
                    <p key={c}>{asI18n(c)}</p>
                  ))}
                </div>
              )}
              {link && link.evidence.length > 0 && (
                <Disclosure label={m.outline__evidence()}>
                  {link.evidence.map((q) => (
                    <blockquote key={q} className="mt-2 border-s-2 ps-2 leading-relaxed">
                      {asI18n(q)}
                    </blockquote>
                  ))}
                </Disclosure>
              )}
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
