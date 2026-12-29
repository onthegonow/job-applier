import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { ChevronRight, LoaderCircle, Sparkles } from 'lucide-react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'
import { Item, ItemContent } from '@project/blocks/ui/item'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { useDraft } from '@/lib/draft'
import { onboardingKey, useOnboarding, useSuggestSearch } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'
import {
  add,
  changed,
  changes,
  drop,
  find,
  levels,
  limits,
  move,
  pick,
  rebase,
  same,
  split,
  unique,
  type Changes,
  type Idea,
  type Kind,
  type Target,
  type Targets,
} from '@/lib/priorities'
import { RankRow } from './RankRow'
import { SaveBar } from './SaveBar'

const read = () => desktop.post('/search/targets/read', {})
type View = Awaited<ReturnType<typeof read>>
const queryKey = ['search-targets']

type Saved = Targets & { version: number }
const savedOf = ({ version, roles, industries }: View): Saved => ({
  version,
  roles,
  industries: industries.map(({ name }) => ({ name, titles: [] })),
})
const ideasOf = ({ suggested }: View): Record<Kind, Idea[]> => ({
  roles: suggested.roles,
  industries: suggested.industries.map((each) => ({ ...each, titles: [] })),
})

/** Unsaved work: what it started from, the two lists now, and all that was in them meanwhile. */
type Work = { base: Saved; now: Targets; seen: Targets }
const kinds = ['roles', 'industries'] as const
const both = (make: (kind: Kind) => Target[]): Targets => ({
  roles: make('roles'),
  industries: make('industries'),
})
/** Every target of both lists with all its titles, so that an unticked one can be ticked again. */
const together = (first: Target[], second: Target[]) => [
  ...first.map((each) => ({
    name: each.name,
    titles: unique([...each.titles, ...(find(second, each.name)?.titles ?? [])]),
  })),
  ...second.filter(({ name }) => !find(first, name)),
]
const differ = (a: Targets, b: Targets) => kinds.some((kind) => changed(changes(a[kind], b[kind])))

/** Keeps unsaved work, and puts it on top of what was changed elsewhere. */
function useWork(data: View | undefined) {
  const { draft, edit, saved: clear } = useDraft<Work>('search-targets')
  const work = draft?.base && draft.now && draft.seen ? (draft as Work) : null
  const [news, setNews] = useState<Record<Kind, Changes>>()
  const write = (next: Work | null) => {
    if (next && differ(next.base, next.now)) edit(next)
    else if (draft) clear(draft)
  }
  const newer = (from: Work, view: View) => {
    const base = savedOf(view)
    write({
      base,
      now: both((kind) => rebase(from.base[kind], from.now[kind], base[kind])),
      seen: both((kind) => together(from.seen[kind], base[kind])),
    })
  }
  const latest = useRef({ work, newer })
  useLayoutEffect(() => {
    latest.current = { work, newer }
  })
  const shown = useRef<Saved>(undefined)
  useEffect(() => {
    if (!data) return
    const { work: mine, newer: adopt } = latest.current
    const before = mine?.base ?? shown.current
    const base = savedOf(data)
    shown.current = base
    if (!before || before.version === base.version) return
    if (differ(before, base))
      setNews({
        roles: changes(before.roles, base.roles),
        industries: changes(before.industries, base.industries),
      })
    if (mine) adopt(mine, data)
  }, [data])
  return {
    work,
    write,
    news,
    clearNews: () => setNews(undefined),
    /** After a save: later edits stay, on top of what was saved. */
    saved: (sent: Targets, view: View) => {
      shown.current = savedOf(view)
      setNews(undefined)
      const mine = latest.current.work
      if (mine) newer({ ...mine, base: { ...sent, version: mine.base.version } }, view)
    },
  }
}

const list = (names: string[]) => names.join(', ')
/** What changed in one list, in a few words. */
function Difference({ kind, what }: { kind: Kind; what: Changes }) {
  if (!changed(what)) return null
  const parts = [
    what.added.length > 0 && m.targets__added({ names: list(what.added) }),
    what.removed.length > 0 && m.targets__removed({ names: list(what.removed) }),
    what.titles.length > 0 && m.targets__titlesChanged({ names: list(what.titles) }),
    what.moved && m.targets__reordered(),
  ].filter((part) => part !== false)
  return (
    <p>
      <span className="me-1 text-muted-foreground">{words[kind].changes()}</span>
      {parts.map((part) => (
        <span key={part} className="me-1">
          {part}
        </span>
      ))}
    </p>
  )
}

const words = {
  roles: {
    title: () => m.targets__roles(),
    changes: () => m.targets__rolesChanges(),
    empty: () => m.targets__rolesEmpty(),
    ideas: () => m.targets__rolesIdeas(),
    add: () => m.targets__rolesAdd(),
  },
  industries: {
    title: () => m.targets__industries(),
    changes: () => m.targets__industriesChanges(),
    empty: () => m.targets__industriesEmpty(),
    ideas: () => m.targets__industriesIdeas(),
    add: () => m.targets__industriesAdd(),
  },
}

/** A field for one or more names. What does not fit stays in it. */
function AddField({
  label,
  hint,
  onAdd,
}: {
  label: I18nString
  hint: I18nString
  onAdd: (names: string[]) => { left: string[]; problem?: I18nString }
}) {
  const id = useId()
  const [text, type] = useState('')
  const [refused, refuse] = useState<I18nString>()
  const field = useRef<HTMLTextAreaElement>(null)
  const submit = () => {
    const names = split(text)
    if (names.length) {
      const { left, problem: why } = onAdd(names)
      type(left.join(', '))
      refuse(why)
    }
    field.current?.focus()
  }
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-start gap-2">
        <Textarea
          ref={field}
          id={id}
          rows={1}
          variant="line"
          className="min-w-0 flex-1"
          aria-describedby={id + 'hint'}
          aria-invalid={!!refused}
          value={text}
          onChange={(event) => {
            type(event.target.value)
            refuse(undefined)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            submit()
          }}
        />
        <Button type="button" variant="outline" aria-disabled={!text.trim()} onClick={submit}>
          {m.targets__add()}
        </Button>
      </div>
      <p id={id + 'hint'} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {refused && (
        <p role="alert" className="text-sm">
          {refused}
        </p>
      )}
    </div>
  )
}

/** The levels of one role: tick any mix of them, or add more. */
function Titles({
  role,
  options,
  reason,
  onChange,
}: {
  role: Target
  options: { title: string; fits: boolean }[]
  reason?: string
  onChange: (titles: string[]) => void
}) {
  const id = useId()
  const picked = (title: string) => role.titles.some((each) => same(each, title))
  const every = options.map(({ title }) => title)
  const all = every.every(picked)
  return (
    <div className="space-y-3 pt-2 pb-1">
      {reason && <p className="text-sm text-muted-foreground wrap-anywhere">{asI18n(reason)}</p>}
      <div role="group" aria-label={m.targets__titlesOf({ name: role.name })} className="space-y-2">
        {options.length > 1 && (
          <Label>
            <Checkbox
              checked={all || 'indeterminate'}
              // Clearing all of them would take the role off the list, so one tick stays.
              onCheckedChange={() =>
                onChange(all ? every.slice(0, 1) : every.slice(0, limits.titles))
              }
            />
            {m.targets__allLevels()}
          </Label>
        )}
        <ul className="space-y-2">
          {options.map(({ title, fits }, i) => (
            <li key={title} className="flex items-start gap-2">
              <Checkbox
                id={id + i}
                aria-describedby={fits ? undefined : id + i + 'fit'}
                checked={picked(title)}
                onCheckedChange={(on) =>
                  onChange(every.filter((each) => (each === title ? on === true : picked(each))))
                }
              />
              <div className="min-w-0 wrap-anywhere">
                <Label htmlFor={id + i}>{asI18n(title)}</Label>
                {!fits && (
                  <p id={id + i + 'fit'} className="mt-1 text-xs text-muted-foreground">
                    {m.targets__stretch()}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
      <AddField
        label={m.targets__titlesAdd()}
        hint={m.targets__commas()}
        onAdd={(names) => {
          const next = unique([...role.titles, ...names])
          const fitting = next
            .filter((title) => title.length <= limits.name)
            .slice(0, limits.titles)
          onChange(fitting)
          const left = names.filter((title) => !fitting.some((each) => same(each, title)))
          return {
            left,
            problem: left.length ? m.targets__titlesLimit({ count: limits.titles }) : undefined,
          }
        }}
      />
    </div>
  )
}

function TargetList({
  kind,
  now,
  before,
  ideas,
  onChange,
}: {
  kind: Kind
  now: Target[]
  /** Everything that is or was in the list, with every title it had. */
  before: Target[]
  ideas: Idea[]
  onChange: (next: Target[]) => void
}) {
  const id = useId()
  const root = useRef<HTMLElement>(null)
  const [opened, open] = useState<string>()
  const [said, say] = useState<I18nString>()
  const focus = useRef<string>(undefined)
  const text = words[kind]
  const roles = kind === 'roles'
  // A row that moves takes the focus with it, whichever part of the list it ends in.
  useLayoutEffect(() => {
    const wanted = focus.current
    if (!wanted) return
    focus.current = undefined
    for (const element of root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])
      if (element.dataset.focus === wanted) return element.focus()
  })
  const idOf = (name: string) => kind + ':' + name.toLowerCase()

  const reorder = (name: string, to: number, part: string) => {
    const from = now.findIndex((each) => each.name === name)
    if (to < 0 || to >= now.length || to === from) return
    focus.current = idOf(name) + part
    say(m.targets__moved({ name, place: to + 1, count: now.length }))
    onChange(move(now, from, to))
  }
  const tick = (target: Target) => {
    const next = pick(now, target)
    if (next.length > limits.list) return say(m.targets__limit({ count: limits.list }))
    focus.current = idOf(target.name) + ':check'
    say(m.targets__picked({ name: target.name, place: next.length }))
    onChange(next)
  }
  const untick = (name: string) => {
    focus.current = idOf(name) + ':check'
    say(m.targets__unpicked({ name }))
    onChange(drop(now, name))
  }

  const taken = now.flatMap(({ titles }) => titles)
  const isTaken = (title: string) => taken.some((each) => same(each, title))
  const optionsOf = (name: string) => {
    const known = find(ideas, name)?.titles ?? []
    const had = [...(find(before, name)?.titles ?? []), ...(find(now, name)?.titles ?? [])]
    return [
      ...known,
      ...unique(had)
        .filter((title) => !known.some((each) => same(each.title, title)))
        .map((title) => ({ title, fits: true })),
    ]
  }
  // Those the person had picked stay within reach, unless other roles have all their titles now.
  const own = before.filter(
    ({ name, titles }) => !find(ideas, name) && !(titles.length && titles.every(isTaken)),
  )
  const offered: Idea[] = [
    ...own.map(({ name }) => ({
      name,
      reason: m.targets__before(),
      titles: optionsOf(name),
    })),
    ...ideas,
  ].filter(({ name }) => !find(now, name))
  const full = now.length >= limits.list

  return (
    <section ref={root} aria-labelledby={id} className="min-w-0 space-y-6">
      <div className="space-y-2">
        <h3 id={id} className="font-semibold">
          {text.title()}
        </h3>
        {now.length ? (
          <ol className="border-y">
            {now.map(({ name, titles }, i) => {
              const options = roles ? optionsOf(name) : []
              const alone = options.length === 1 && same(options[0].title, name)
              const isOpen = opened === name
              const searched = list(titles)
              return (
                <Fragment key={name}>
                  {i === 3 && (
                    <li className="border-b py-1.5 text-xs text-muted-foreground">
                      {m.targets__below()}
                    </li>
                  )}
                  <RankRow
                    id={idOf(name)}
                    name={name}
                    position={i + 1}
                    count={now.length}
                    top={i < 3}
                    onMove={(to) => reorder(name, to - 1, ':handle')}
                    onStep={(by, part) => reorder(name, i + by, part)}
                  >
                    <div className="flex items-start gap-2">
                      <Checkbox
                        id={id + 'p' + i}
                        data-focus={idOf(name) + ':check'}
                        checked
                        onCheckedChange={() => untick(name)}
                      />
                      <Label htmlFor={id + 'p' + i} className="min-w-0 wrap-anywhere">
                        {asI18n(name)}
                      </Label>
                    </div>
                    {roles && (
                      <Collapsible open={isOpen} onOpenChange={(on) => open(on ? name : undefined)}>
                        <CollapsibleTrigger asChild>
                          <Button
                            type="button"
                            className="group max-w-full"
                            variant="ghost"
                            size="cell"
                          >
                            <ChevronRight className="size-4 transition-transform group-aria-expanded:rotate-90 rtl:rotate-180" />
                            <span className="min-w-0 text-muted-foreground wrap-anywhere">
                              {alone
                                ? m.targets__titlesMore()
                                : isOpen || (titles.length === 1 && same(titles[0], name))
                                  ? m.targets__titlesCount({
                                      picked: titles.length,
                                      count: options.length,
                                    })
                                  : asI18n(searched)}
                            </span>
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <Titles
                            role={{ name, titles }}
                            options={options}
                            reason={find(ideas, name)?.reason}
                            onChange={(next) =>
                              next.length
                                ? onChange(pick(now, { name, titles: next }))
                                : untick(name)
                            }
                          />
                        </CollapsibleContent>
                      </Collapsible>
                    )}
                  </RankRow>
                </Fragment>
              )
            })}
          </ol>
        ) : (
          <p className="border-y py-3 text-sm text-muted-foreground">{text.empty()}</p>
        )}
      </div>
      {offered.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-sm text-muted-foreground">{text.ideas()}</h4>
          <ul>
            {offered.map((idea, i) => (
              <Item key={idea.name} asChild size="row">
                <li>
                  <Checkbox
                    id={id + 'o' + i}
                    data-focus={idOf(idea.name) + ':check'}
                    aria-describedby={idea.reason ? id + 'o' + i + 'why' : undefined}
                    checked={false}
                    disabled={full}
                    onCheckedChange={() => {
                      const had = find(before, idea.name)?.titles
                      if (roles && idea.titles.length > 1) open(idea.name)
                      tick({
                        name: idea.name,
                        titles: roles ? (had?.length ? had : levels(idea)) : [],
                      })
                    }}
                  />
                  <ItemContent className="min-w-0">
                    <Label htmlFor={id + 'o' + i} className="wrap-anywhere">
                      {asI18n(idea.name)}
                    </Label>
                    {idea.reason && (
                      <p
                        id={id + 'o' + i + 'why'}
                        className="text-sm text-muted-foreground wrap-anywhere"
                      >
                        {asI18n(idea.reason)}
                      </p>
                    )}
                  </ItemContent>
                  {roles && idea.titles.length > 1 && (
                    <Badge variant="secondary">
                      {m.targets__levels({ count: idea.titles.length })}
                    </Badge>
                  )}
                </li>
              </Item>
            ))}
          </ul>
        </div>
      )}
      <AddField
        label={text.add()}
        hint={m.targets__commas()}
        onAdd={(typed) => {
          const { list: next, left } = add(now, typed, offeredAndPicked(ideas, before), kind)
          if (next !== now) {
            say(m.targets__addedNow({ names: list(changes(now, next).added) }))
            onChange(next)
          }
          return {
            left,
            problem: left.length ? m.targets__limit({ count: limits.list }) : undefined,
          }
        }}
      />
      <p role="status" className="sr-only">
        {said}
      </p>
    </section>
  )
}

/** Typed names are compared with the suggestions, and with what the person had picked before. */
const offeredAndPicked = (ideas: Idea[], before: Target[]): Idea[] => [
  ...ideas,
  ...before
    .filter(({ name }) => !find(ideas, name))
    .map(({ name, titles }) => ({ name, titles: titles.map((title) => ({ title, fits: true })) })),
]

/** Where the suggestions stand, and what to do about it. */
function Suggestions({ suggested }: Pick<View, 'suggested'>) {
  const client = useQueryClient()
  const { data } = useOnboarding()
  const ask = useSuggestSearch()
  const { state } = suggested
  const reading = state === 'reading' || ask.isPending
  const noResume = !!data && !data.resume
  const some = suggested.roles.length + suggested.industries.length > 0
  const text = reading
    ? m.targets__reading()
    : noResume
      ? m.targets__noResume()
      : state === 'no_text'
        ? m.targets__noText()
        : state === 'failed'
          ? m.targets__failed()
          : some
            ? m.targets__ready()
            : m.targets__none()
  const Icon = reading ? LoaderCircle : Sparkles
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      <Icon
        aria-hidden
        className={
          reading
            ? 'size-4 shrink-0 motion-safe:animate-spin'
            : 'size-4 shrink-0 text-muted-foreground'
        }
      />
      <p role="status" className="min-w-0 flex-1 basis-56">
        {text}
      </p>
      {!noResume && (
        <Button
          type="button"
          size="sm"
          variant={some ? 'ghost' : 'outline'}
          aria-disabled={reading}
          onClick={() =>
            !reading &&
            ask.mutate(undefined, {
              onSettled: () => void client.invalidateQueries({ queryKey }),
            })
          }
        >
          {state === 'failed'
            ? m.targets__retry()
            : some
              ? m.targets__again()
              : m.targets__suggest()}
        </Button>
      )}
      {ask.isError && (
        <p role="alert" className="basis-full">
          {whatFailed(ask.error, m.targets__failed())}
        </p>
      )}
    </div>
  )
}

const outdated = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 409

/** What the person looks for: roles and industries, each in an order of its own. */
export function SearchTargets() {
  const client = useQueryClient()
  const { data, isError, refetch } = useQuery({
    queryKey,
    queryFn: read,
    // The person can change them in the main chat, too.
    refetchInterval: 5000,
  })
  const { work, write, news, clearNews, saved } = useWork(data)
  const save = useMutation({
    mutationFn: ({ version, now }: { version: number; now: Targets }) =>
      desktop.post('/search/targets/save', {
        version,
        roles: now.roles,
        industries: now.industries.map(({ name }) => ({ name })),
      }),
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: (view, { now }) => {
      saved(now, view)
      client.setQueryData<View>(queryKey, view)
      // The search, the list, the scores and the résumé branches all follow from these.
      for (const key of [onboardingKey, ['tracker'], ['setup'], ['resume-branches']])
        void client.invalidateQueries({ queryKey: key })
    },
    // An outdated save changed nothing. The newer version is read, and the edits go on top of it.
    onError: (error) => outdated(error) && refetch(),
  })
  usePendingEdit(!!work)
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
  const base = work?.base ?? savedOf(data)
  const now = work?.now ?? base
  const seen = work?.seen ?? base
  const ideas = ideasOf(data)
  const edit = (kind: Kind, next: Target[]) =>
    write({
      base,
      now: { ...now, [kind]: next },
      seen: { ...seen, [kind]: together(together(seen[kind], now[kind]), next) },
    })
  return (
    <div className="@container space-y-6">
      <div className="space-y-1 text-sm text-pretty">
        <p>{m.targets__intro()}</p>
        <p className="text-muted-foreground">{m.targets__chat()}</p>
      </div>
      <Suggestions suggested={data.suggested} />
      <div className="grid gap-x-8 gap-y-8 @2xl:grid-cols-2">
        {kinds.map((kind) => (
          <TargetList
            key={kind}
            kind={kind}
            now={now[kind]}
            before={seen[kind]}
            ideas={ideas[kind]}
            onChange={(next) => edit(kind, next)}
          />
        ))}
      </div>
      {news && (
        <div role="status" className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm">
          <div className="min-w-0 flex-1 basis-56 wrap-anywhere">
            <p className="font-medium">{m.targets__news()}</p>
            {kinds.map((kind) => (
              <Difference key={kind} kind={kind} what={news[kind]} />
            ))}
            {work && <p>{m.targets__newsKept()}</p>}
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={clearNews}>
            {m.targets__newsOk()}
          </Button>
        </div>
      )}
      <SaveBar
        dirty={!!work}
        saved={data.savedAt !== null}
        unconfirmed={
          !data.ranked && base.roles.length + base.industries.length > 0
            ? m.targets__unranked()
            : undefined
        }
        pending={save.isPending}
        onSave={() => save.mutate({ version: base.version, now })}
        onUndo={() => {
          write(null)
          save.reset()
        }}
      >
        {kinds.map((kind) => (
          <Difference key={kind} kind={kind} what={changes(base[kind], now[kind])} />
        ))}
      </SaveBar>
      {save.isError && (
        <p role="alert" className="text-sm">
          {outdated(save.error)
            ? m.targets__outdated()
            : whatFailed(save.error, m.targets__saveFailed())}
        </p>
      )}
    </div>
  )
}
