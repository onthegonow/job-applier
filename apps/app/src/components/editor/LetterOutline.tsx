import { useGeneration, ReviewReport } from './Generation'
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient, useIsMutating } from '@tanstack/react-query'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Card, CardContent } from '@project/blocks/ui/card'
import { Textarea } from '@project/blocks/ui/textarea'
import { m, asI18n } from '@/i18n/messages'
import { desktop, usePendingEdit } from '@/lib/desktop'

type Region = 'EU' | 'US'
const read = (id: string, region: Region) => desktop.post('/editor/outline/read', { id, region })
type Plan = Awaited<ReturnType<typeof read>>
type Sections = Plan['defaults']
type Scope = 'default' | 'job'
type Edit = { revision: string; sections: Sections }
export function useLetterOutline(
  id: string,
  region: Region | undefined,
  version: string | undefined,
  existing: boolean,
) {
  const client = useQueryClient()
  const key = ['outline', id, region, 'letter', existing]
  const [edits, set] = useState<Edit>()
  const [scope, choose] = useState<Scope>('job')
  const query = useQuery({
    queryKey: key,
    queryFn: () => read(id, region!),
    enabled: !!region && !!version,
    retry: false,
  })
  const plan = query.data
  const generation = useGeneration(id, region, 'letter', version, plan)
  const sections = edits?.sections ?? (scope === 'default' ? plan?.defaults : plan?.sections) ?? []
  const rankPending = useIsMutating({ mutationKey: ['rank', id] }) > 0
  const save = useMutation({
    mutationFn: (target: Scope | 'inherit') =>
      desktop.post('/editor/outline/save', {
        id,
        region: region!,
        scope: target,
        revision: edits?.revision ?? plan!.revision,
        sections: sections.map(({ key, instruction }) => ({ key, instruction })),
      }),
    onSuccess: (result) => {
      set(undefined)
      client.setQueryData(key, result)
      void client.invalidateQueries({ queryKey: ['outline'] })
    },
  })
  const update = (sections: Sections) => {
    save.reset()
    set({ sections, revision: edits?.revision ?? plan!.revision })
  }
  const busy = save.isPending || generation.generate.isPending || rankPending
  const running = generation.running
  usePendingEdit(!!edits || busy)
  return {
    scope,
    choose,
    plan,
    sections,
    update,
    edits,
    reset: () => {
      set(undefined)
      save.reset()
    },
    busy,
    running,
    generation,
    save,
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
  const { scope, choose, plan, sections, update, edits, reset, busy, generation, save, query } =
    state
  if (!plan)
    return query.isError ? (
      <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
    ) : (
      <p>{m.job__loading()}</p>
    )
  const move = (i: number, direction: number) => {
    const next = sections.slice()
    const [picked] = next.splice(i, 1)
    next.splice(i + direction, 0, picked)
    update(next)
  }
  return (
    <div className="space-y-4 p-4 text-sm lg:p-6">
      <div className="flex flex-wrap items-center gap-2">
        {(['job', 'default'] as const).map((s) => (
          <Button
            key={s}
            size="sm"
            disabled={busy || !!edits}
            aria-pressed={scope === s}
            variant={s === scope ? 'secondary' : 'ghost'}
            onClick={() => choose(s)}
          >
            {m[`outline__${s}`]()}
          </Button>
        ))}
        {scope === 'job' && plan.custom && !edits && (
          <Button
            size="sm"
            disabled={busy}
            variant="outline"
            onClick={() => save.mutate('inherit')}
          >
            {m.outline__inherit()}
          </Button>
        )}
        {edits && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>
            {m.outline__reset()}
          </Button>
        )}
        <Button
          size="sm"
          className="ms-auto"
          disabled={busy || !edits || sections.some((s) => !s.instruction.trim())}
          onClick={() => save.mutate(scope)}
        >
          {m.outline__save()}
        </Button>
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
      {edits && <p role="status">{m.outline__unsaved()}</p>}
      {save.isSuccess && <p role="status">{m.outline__saved()}</p>}
      {save.isError && <p role="alert">{m.outline__error()}</p>}
      {scope === 'job' && <ReviewReport state={generation} version={version} />}
      {sections.map(({ key, instruction }, i) => {
        const link = scope === 'job' ? plan.sections.find((s) => s.key === key) : undefined
        const name = m[`outline__${key}`]()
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
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={m.outline__down({ name })}
                      disabled={i === sections.length - 1 || busy}
                      onClick={() => move(i, 1)}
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
                value={instruction}
                maxLength={900}
                onChange={(event) =>
                  update(
                    sections.map((s, n) =>
                      n === i ? { ...s, instruction: event.target.value } : s,
                    ),
                  )
                }
              />
              {link && link.criteria.length > 0 && (
                <div className="space-y-1 text-xs">
                  <h4 className="font-medium text-muted-foreground">{m.outline__criteria()}</h4>
                  {link.criteria.map((c) => (
                    <p key={c}>{asI18n(c)}</p>
                  ))}
                </div>
              )}
              {link && link.evidence.length > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer font-medium text-muted-foreground">
                    {m.outline__evidence()}
                  </summary>
                  {link.evidence.map((q) => (
                    <blockquote key={q} className="mt-2 border-s-2 ps-2 leading-relaxed">
                      {asI18n(q)}
                    </blockquote>
                  ))}
                </details>
              )}
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
