import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { ChevronRight, LoaderCircle, Sparkles, Trash2 } from 'lucide-react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'
import { Item, ItemActions, ItemContent } from '@project/blocks/ui/item'
import { Label } from '@project/blocks/ui/label'
import { Switch } from '@project/blocks/ui/switch'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { useAutosave } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { readDraft, useDraft, writeDraft } from '@/lib/draft'
import { onboardingKey, targetsKey, useOnboarding, useSuggestSearch } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'
import {
  add,
  bySeniority,
  changes,
  drop,
  find,
  levels,
  limits,
  merge,
  move,
  pick,
  remove,
  removeTitle,
  same,
  split,
  tidy,
  underOwn,
  unique,
  wholeTitle,
  type Idea,
  type Kind,
  type Target,
  type Targets,
} from '@/lib/priorities'
import { isLevelOnly } from '../../../../../packages/functions/src/job-applier/title-groups'
import { RankRow } from './RankRow'
import { SaveState } from './SaveState'

const read = () => desktop.post('/search/targets/read', {})
type View = Awaited<ReturnType<typeof read>>

const savedOf = ({ roles, industries, deleted }: View): Targets => ({
  roles,
  industries: industries.map(({ name }) => ({ name, titles: [] })),
  deleted,
})
const ideasOf = ({ suggested }: View): Record<Kind, Idea[]> => ({
  roles: suggested.roles,
  industries: suggested.industries.map((each) => ({ ...each, titles: [] })),
})

type Lists = Record<Kind, Target[]>
const kinds = ['roles', 'industries'] as const
/** Every target of both lists with all its titles, so that an unticked one can be ticked again. */
const together = (first: Target[], second: Target[]) => [
  ...first.map((each) => ({
    name: each.name,
    titles: unique([...each.titles, ...(find(second, each.name)?.titles ?? [])]),
  })),
  ...second.filter(({ name }) => !find(first, name)),
]

const draftKey = 'search-targets'
const seenKey = 'search-targets-seen'
const nothingDeleted = { roles: [], titles: [], industries: [] }

/**
 * Takes over what was typed while this page still had a Save button. Levels without their work,
 * such as "Senior", are left out and given back, for the person to write in full.
 */
function takeOverDraft(): string[] {
  const old = readDraft(draftKey) as Partial<Record<'base' | 'now' | 'seen', Lists>> | undefined
  if (!old?.seen) return []
  const { base, now, seen } = old
  if (!base || !now) {
    writeDraft(draftKey, undefined)
    return []
  }
  const whole = ({ roles, industries }: Lists): Lists => ({
    industries,
    roles: roles
      .map((role) => ({ ...role, titles: role.titles.filter((title) => !isLevelOnly(title)) }))
      .filter(({ titles }) => titles.length),
  })
  const full = (lists: Lists): Targets => ({ ...lists, deleted: nothingDeleted })
  const { roles, industries } = base
  writeDraft(draftKey, { base: full({ roles, industries }), now: full(whole(now)) })
  writeDraft(seenKey, whole(seen))
  return now.roles.flatMap(({ titles }) => titles.filter(isLevelOnly))
}

const list = (names: string[]) => names.join(', ')

const words = {
  roles: {
    title: () => m.targets__roles(),
    empty: () => m.targets__rolesEmpty(),
    ideas: () => m.targets__rolesIdeas(),
    add: () => m.targets__rolesAdd(),
  },
  industries: {
    title: () => m.targets__industries(),
    empty: () => m.targets__industriesEmpty(),
    ideas: () => m.targets__industriesIdeas(),
    add: () => m.targets__industriesAdd(),
  },
}

/** A field for one or more names. What does not fit stays in it. */
function AddField({
  label,
  hint,
  focusId,
  onAdd,
}: {
  label: I18nString
  hint: I18nString
  focusId: string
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
          data-focus={focusId}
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

/** Takes something off the page. It is saved at once, and Undo brings it back. */
function Delete({
  name,
  focusId,
  onDelete,
}: {
  name: string
  focusId: string
  onDelete: () => void
}) {
  const label = m.targets__delete({ name })
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      title={label}
      aria-label={label}
      data-focus={focusId}
      onClick={onDelete}
    >
      <Trash2 />
    </Button>
  )
}

/** The levels of one role: tick any mix of them, add more or delete some. */
function Titles({
  role,
  options,
  reason,
  focusId,
  onChange,
  onDelete,
}: {
  role: Target
  options: Idea['titles']
  reason?: string
  focusId: string
  onChange: (titles: string[]) => void
  /** `near` is what stands beside it, for the focus. */
  onDelete: (title: string, near?: string) => void
}) {
  const id = useId()
  const picked = (title: string) => role.titles.some((each) => same(each, title))
  const every = options.map(({ title }) => title)
  const all = every.every(picked)
  return (
    <div className="space-y-3 pt-2 pb-1">
      {reason && <p className="text-sm text-muted-foreground wrap-anywhere">{asI18n(reason)}</p>}
      <div role="group" aria-label={m.targets__titlesOf({ name: role.name })} className="space-y-1">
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
        <ul>
          {options.map(({ title, recommended }, i) => (
            <li key={title} className="flex items-start gap-2">
              <Checkbox
                id={id + i}
                className="mt-1.5"
                aria-describedby={recommended ? id + i + 'fit' : undefined}
                checked={picked(title)}
                onCheckedChange={(on) =>
                  onChange(every.filter((each) => (each === title ? on === true : picked(each))))
                }
              />
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-1.5 wrap-anywhere">
                <Label htmlFor={id + i} long>
                  {asI18n(title)}
                </Label>
                {recommended && (
                  <Badge id={id + i + 'fit'} variant="secondary">
                    {m.targets__recommended()}
                  </Badge>
                )}
              </div>
              <Delete
                name={title}
                focusId={focusId + title.toLowerCase()}
                onDelete={() => onDelete(title, every[i + 1] ?? every[i - 1])}
              />
            </li>
          ))}
        </ul>
      </div>
      <AddField
        label={m.targets__titlesAdd()}
        hint={m.targets__commas()}
        focusId={focusId}
        onAdd={(names) => {
          const whole = names.map((name) => wholeTitle(name, every) ?? name)
          const next = unique([...role.titles, ...whole])
          const fitting = next
            .filter((title) => title.length <= limits.name && !isLevelOnly(title))
            .slice(0, limits.titles)
          onChange(fitting)
          const left = whole.filter((title) => !fitting.some((each) => same(each, title)))
          const level = left.find(isLevelOnly)
          return {
            left,
            problem: level
              ? m.targets__wholeTitle({ level, example: every[0] })
              : left.length
                ? m.targets__titlesLimit({ count: limits.titles })
                : undefined,
          }
        }}
      />
    </div>
  )
}

function TargetList({
  kind,
  all,
  before,
  ideas,
  onChange,
}: {
  kind: Kind
  all: Targets
  /** Everything that is or was in the list, with every title it had. */
  before: Target[]
  ideas: Idea[]
  onChange: (next: Targets) => void
}) {
  const id = useId()
  const root = useRef<HTMLElement>(null)
  const [opened, open] = useState<string>()
  const [said, say] = useState<I18nString>()
  const focus = useRef<string>(undefined)
  const text = words[kind]
  const roles = kind === 'roles'
  const now = all[kind]
  // A row that moves takes the focus with it, whichever part of the list it ends in.
  useLayoutEffect(() => {
    const wanted = focus.current
    if (!wanted) return
    focus.current = undefined
    for (const element of root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])
      if (element.dataset.focus === wanted) return element.focus()
  })
  const idOf = (name: string) => kind + ':' + name.toLowerCase()
  const addId = kind + ' add'

  const put = (next: Target[]) => onChange(tidy({ ...all, [kind]: next }))
  const reorder = (name: string, to: number, part: string) => {
    const from = now.findIndex((each) => each.name === name)
    if (to < 0 || to >= now.length || to === from) return
    focus.current = idOf(name) + part
    say(m.targets__moved({ name, place: to + 1, count: now.length }))
    put(move(now, from, to))
  }
  const tick = (target: Target) => {
    const next = pick(now, target)
    if (next.length > limits.list) return say(m.targets__limit({ count: limits.list }))
    focus.current = idOf(target.name) + ':check'
    say(m.targets__picked({ name: target.name, place: next.length }))
    put(next)
  }
  const untick = (name: string) => {
    focus.current = idOf(name) + ':check'
    say(m.targets__unpicked({ name }))
    put(drop(now, name))
  }
  /** `beside` is the list it is shown in. */
  const discard = (name: string, beside: { name: string }[]) => {
    const at = beside.findIndex((each) => each.name === name)
    const near = beside[at + 1] ?? beside[at - 1]
    focus.current = near ? idOf(near.name) + ':delete' : addId
    say(m.targets__deleted({ name }))
    onChange(remove(all, kind, name, find(ideas, name)))
  }
  const switched = (name: string, active: boolean) => {
    say(active ? m.targets__on({ name }) : m.targets__off({ name }))
    put(now.map((each) => (each.name === name ? { ...each, active } : each)))
  }
  const on = now.filter(({ active }) => active)

  const taken = now.flatMap(({ titles }) => titles)
  const isTaken = (title: string) => taken.some((each) => same(each, title))
  const optionsOf = (name: string) =>
    bySeniority(
      unique([
        ...(find(ideas, name)?.titles ?? []).map(({ title }) => title),
        ...(find(before, name)?.titles ?? []),
        ...(find(now, name)?.titles ?? []),
      ]).filter(
        (title) =>
          !all.deleted.titles.some((each) => same(each, title)) &&
          // A title that is picked in another role stands there.
          (!isTaken(title) || !!find(now, name)?.titles.some((each) => same(each, title))),
      ),
      ideas,
    )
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
  ].filter(
    ({ name, titles }) =>
      !find(now, name) &&
      !all.deleted[kind].some((each) => same(each, name)) &&
      (!roles || titles.length > 0),
  )
  const full = now.length >= limits.list

  return (
    <section ref={root} aria-labelledby={id} className="min-w-0 space-y-6">
      <div className="space-y-2">
        <h3 id={id} className="font-semibold">
          {text.title()}
        </h3>
        {now.length ? (
          <ol className="border-y">
            {now.map(({ name, titles, active }, i) => {
              const options = roles ? optionsOf(name) : []
              const alone = options.length === 1 && same(options[0].title, name)
              const isOpen = opened === name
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
                    actions={
                      <Delete
                        name={name}
                        focusId={idOf(name) + ':delete'}
                        onDelete={() => discard(name, now)}
                      />
                    }
                  >
                    <div className="flex items-start gap-2">
                      <Checkbox
                        id={id + 'p' + i}
                        data-focus={idOf(name) + ':check'}
                        checked
                        onCheckedChange={() => untick(name)}
                      />
                      <Label htmlFor={id + 'p' + i} long className="min-w-0 wrap-anywhere">
                        {asI18n(name)}
                      </Label>
                    </div>
                    {roles && (
                      <Label long>
                        <Switch
                          size="sm"
                          checked={!!active}
                          // One stays on, or nothing would be searched.
                          disabled={active && on.length === 1}
                          aria-label={m.targets__searchFor({ name })}
                          onCheckedChange={(to) => switched(name, to)}
                        />
                        {active ? m.targets__searched() : m.targets__notSearched()}
                      </Label>
                    )}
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
                                : titles.length >= options.length
                                  ? m.targets__titlesAll({ count: options.length })
                                  : m.targets__titlesCount({
                                      picked: titles.length,
                                      count: options.length,
                                    })}
                            </span>
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <Titles
                            role={{ name, titles }}
                            options={options}
                            reason={find(ideas, name)?.reason}
                            focusId={idOf(name) + ' title '}
                            onChange={(next) =>
                              next.length ? put(pick(now, { name, titles: next })) : untick(name)
                            }
                            onDelete={(title, near) => {
                              if (titles.length === 1 && same(titles[0], title))
                                return discard(name, now)
                              focus.current = idOf(name) + ' title ' + (near ?? '').toLowerCase()
                              say(m.targets__deleted({ name: title }))
                              onChange(removeTitle(all, name, title))
                            }}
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
                      const had = find(before, idea.name)?.titles.filter((title) =>
                        idea.titles.some((each) => same(each.title, title)),
                      )
                      tick({
                        name: idea.name,
                        titles: roles ? (had?.length ? had : levels(idea)) : [],
                      })
                    }}
                  />
                  <ItemContent className="min-w-0">
                    <Label htmlFor={id + 'o' + i} long className="wrap-anywhere">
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
                  <ItemActions>
                    <Delete
                      name={idea.name}
                      focusId={idOf(idea.name) + ':delete'}
                      onDelete={() => discard(idea.name, offered)}
                    />
                  </ItemActions>
                </li>
              </Item>
            ))}
          </ul>
        </div>
      )}
      <AddField
        label={text.add()}
        hint={m.targets__commas()}
        focusId={addId}
        onAdd={(typed) => {
          const { list: next, left } = add(now, typed, offeredAndPicked(ideas, before), kind)
          if (next !== now) {
            say(m.targets__addedNow({ names: list(changes(now, next).added) }))
            put(next)
          }
          const level = roles ? left.find(isLevelOnly) : undefined
          return {
            left,
            problem: level
              ? m.targets__wholeTitle({
                  level,
                  example: ideas[0]?.titles[0]?.title ?? 'Head Nurse',
                })
              : left.length
                ? m.targets__limit({ count: limits.list })
                : undefined,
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
    .map(({ name, titles }) => ({ name, titles: bySeniority(titles, ideas) })),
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
              onSettled: () => void client.invalidateQueries({ queryKey: targetsKey }),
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

/** What the person looks for: roles and industries, each in an order of its own. */
export function SearchTargets() {
  const client = useQueryClient()
  const [unfinished, finish] = useState(takeOverDraft)
  const { data, isError, refetch } = useQuery({
    queryKey: targetsKey,
    queryFn: read,
    // The person can change them in the main chat, too.
    refetchInterval: 5000,
  })
  const { draft: kept, edit: keep } = useDraft<Lists>(seenKey)
  const { now, change, ...state } = useAutosave<Targets, View>({
    name: draftKey,
    queryKey: targetsKey,
    view: data,
    read,
    saved: savedOf,
    merge,
    send: ({ roles, industries, deleted }, { version }) =>
      desktop.post('/search/targets/save', {
        version,
        roles,
        industries: industries.map(({ name }) => ({ name })),
        deleted,
      }),
    onSaved: () => {
      // The search, the list, the scores and the résumé branches all follow from these.
      for (const key of [onboardingKey, ['tracker'], ['setup'], ['resume-branches']])
        void client.invalidateQueries({ queryKey: key })
    },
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
  const seen = (kind: Kind) => together(kept?.[kind] ?? [], now[kind])
  const suggested = ideasOf(data)
  const ideas = {
    ...suggested,
    roles: underOwn(suggested.roles, [...now.roles, ...seen('roles')]),
  }
  return (
    // Relative, or the text for screen readers would stretch the window.
    <div className="@container relative space-y-6">
      <div className="space-y-1 text-sm text-pretty">
        <p>{m.targets__intro()}</p>
        <p className="text-muted-foreground">{m.targets__chat()}</p>
      </div>
      <Suggestions suggested={data.suggested} />
      {unfinished.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <p className="min-w-0 flex-1 basis-56 wrap-anywhere">
            {m.targets__unfinished({ names: list(unfinished) })}
          </p>
          <Button type="button" size="sm" variant="ghost" onClick={() => finish([])}>
            {m.targets__newsOk()}
          </Button>
        </div>
      )}
      <div className="grid gap-x-8 gap-y-8 @2xl:grid-cols-2">
        {kinds.map((kind) => (
          <TargetList
            key={kind}
            kind={kind}
            all={now}
            before={seen(kind)}
            ideas={ideas[kind]}
            onChange={(next) => {
              keep({ roles: seen('roles'), industries: seen('industries') })
              change(() => next)
            }}
          />
        ))}
      </div>
      {/* The page has a margin at its end, which the list would show in below the bar. */}
      <div className="sticky -bottom-6 border-t bg-background py-1">
        <SaveState {...state} saved={data.savedAt !== null} scoring={data.scoring} />
      </div>
    </div>
  )
}
