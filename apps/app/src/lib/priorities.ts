// The order of what a person looks for: roles, industries and the factors that rank a job.

import { targetLimits } from '../../../../packages/functions/src/job-applier/search-targets.schemas'
import { covering, isLevelOnly } from '../../../../packages/functions/src/job-applier/title-groups'

/**
 * A role with the titles that were picked, and whether jobs are searched for it now. An industry
 * has neither.
 */
export type Target = { name: string; titles: string[]; active?: boolean }
export type Kind = 'roles' | 'industries'
export type Deleted = { roles: string[]; titles: string[]; industries: string[] }
export type Targets = Record<Kind, Target[]> & { deleted: Deleted }
/** A title with its place on the ladder of its work. Null: the person typed it. */
export type LevelTitle = { title: string; level: number | null; recommended: boolean }
export type Idea = {
  name: string
  reason?: string
  titles: LevelTitle[]
  /** The names it was suggested under, when it stands under the name of the person's own role. */
  from?: string[]
}

export const limits = targetLimits

const key = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()
export const same = (a: string, b: string) => key(a) === key(b)
const includes = (names: string[], name: string) => names.some((each) => same(each, name))
export const find = <T extends { name: string }>(list: T[], name: string) =>
  list.find((each) => same(each.name, name))

/** The names in a text, separated by commas or line breaks. The first spelling of each stays. */
export const split = (text: string) =>
  unique(text.split(/[,\n]/).map((name) => name.trim().replace(/\s+/g, ' ')))
export const unique = (names: string[]) =>
  names.filter((name, i) => name && names.findIndex((each) => same(each, name)) === i)

export function move<T>(list: T[], from: number, to: number) {
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export const drop = (list: Target[], name: string) => list.filter((each) => !same(each.name, name))

/**
 * Picks a target or changes its titles. A title belongs to one role only, so another role gives it
 * up. A role left without titles goes, and a new one that took them all gets its place.
 */
export function pick(list: Target[], { name, titles }: Target) {
  const next: Target[] = []
  let place = -1
  let there = false
  let active = false
  for (const each of list) {
    if (same(each.name, name)) {
      there = true
      next.push({ ...each, titles })
      continue
    }
    const left = each.titles.filter((title) => !includes(titles, title))
    if (left.length || !each.titles.length) next.push({ ...each, titles: left })
    else {
      if (place < 0) place = next.length
      active ||= !!each.active
    }
  }
  if (!there)
    next.splice(place < 0 ? next.length : place, 0, { name, titles, ...(active && { active }) })
  return next
}

/** One role is always on: the most important one, once the others are off or gone. */
export const settle = (roles: Target[]) =>
  roles.some(({ active }) => active)
    ? roles
    : roles.map((role, i) => (i ? role : { ...role, active: true }))

/** The lists after a change, as the app will save them: what is in one again is not deleted. */
export function tidy({ roles, industries, deleted }: Targets): Targets {
  const without = (gone: string[], there: string[]) => {
    const left = gone.filter((name) => !includes(there, name))
    return left.length === gone.length ? gone : left
  }
  return {
    roles: settle(roles),
    industries,
    deleted: {
      roles: without(deleted.roles, names(roles)),
      titles: without(
        deleted.titles,
        roles.flatMap(({ titles }) => titles),
      ),
      industries: without(deleted.industries, names(industries)),
    },
  }
}

/**
 * Takes a role or an industry off the page, picked or only suggested. What was suggested under its
 * name goes too, unless another role has its levels from there.
 */
export function remove(all: Targets, kind: Kind, name: string, idea?: Idea): Targets {
  const rest = drop(all[kind], name)
  const titles = idea?.titles.map(({ title }) => title) ?? []
  const from = kind === 'roles' && covering(rest, { name, titles }) ? [] : (idea?.from ?? [])
  return tidy({
    ...all,
    [kind]: rest,
    deleted: { ...all.deleted, [kind]: unique([...all.deleted[kind], name, ...from]) },
  })
}

/** Takes one title off the page. A role goes with its last title. */
export function removeTitle(all: Targets, role: string, title: string): Targets {
  const titles = find(all.roles, role)?.titles.filter((each) => !same(each, title)) ?? []
  const deleted = { ...all.deleted, titles: unique([...all.deleted.titles, title]) }
  return titles.length
    ? tidy({ ...all, deleted, roles: pick(all.roles, { name: role, titles }) })
    : remove({ ...all, deleted }, 'roles', role)
}

/** These titles, most senior first, by what the résumé's suggestions say about them. The rest go last. */
export function bySeniority(titles: string[], ideas: Idea[]): LevelTitle[] {
  const known = ideas.flatMap((idea) => idea.titles)
  return titles
    .map(
      (title) =>
        known.find((each) => same(each.title, title)) ?? { title, level: null, recommended: false },
    )
    .sort((a, b) => (b.level ?? 0) - (a.level ?? 0))
}

/**
 * The suggested roles under the names of the roles the person has or had. A suggestion of the same
 * kind of work is no other role: it only adds its levels there.
 */
export function underOwn(ideas: Idea[], own: Target[]): Idea[] {
  const next: Idea[] = []
  for (const idea of ideas) {
    const titles = idea.titles.map(({ title }) => title)
    const name = covering(own, { name: idea.name, titles })?.name ?? idea.name
    const known = find(next, name)
    if (known) {
      known.titles = [...known.titles, ...idea.titles]
      known.from = [...known.from!, idea.name]
    } else next.push({ ...idea, name, from: [idea.name] })
  }
  return next
}

/** The whole title that a level stands for in a role: "Senior" is its shortest title with that word. */
export function wholeTitle(typed: string, titles: string[]) {
  if (!isLevelOnly(typed)) return typed
  const wanted = key(typed).split(' ')
  const [found] = titles
    .filter((title) => !isLevelOnly(title))
    .filter((title) => wanted.every((word) => key(title).split(' ').includes(word)))
    .sort((a, b) => a.length - b.length)
  return found
}

/** What ticking a suggested role picks: every level, for the person to untick. */
export const levels = ({ name, titles }: Idea) =>
  titles.length ? titles.slice(0, limits.titles).map(({ title }) => title) : [name]

/**
 * Adds typed names. One that is a suggested role picks that role, and one that is a level of a
 * role is ticked there. `left` is what does not fit.
 */
export function add(list: Target[], names: string[], ideas: Idea[], kind: Kind) {
  let next = list
  const left: string[] = []
  for (const name of names) {
    if (find(next, name) || next.some(({ titles }) => includes(titles, name))) continue
    const idea = find(ideas, name)
    const family =
      kind === 'roles' && !idea
        ? ideas.find(({ titles }) =>
            includes(
              titles.map(({ title }) => title),
              name,
            ),
          )
        : undefined
    const home = family && find(next, family.name)
    const target = home
      ? { name: home.name, titles: [...home.titles, name] }
      : {
          name: (family ?? idea)?.name ?? name,
          titles: kind === 'industries' ? [] : family || !idea ? [name] : levels(idea),
        }
    const after = pick(next, target)
    if (
      name.length > limits.name ||
      (kind === 'roles' && isLevelOnly(name)) ||
      after.length > limits.list ||
      target.titles.length > limits.titles
    )
      left.push(name)
    else next = after
  }
  return { list: next, left }
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((name, i) => same(name, b[i]))
function names(list: Target[]) {
  return list.map(({ name }) => name)
}

/** What is different between two lists, in the words of the person's list. */
export function changes(before: Target[], after: Target[]) {
  const stayed = after.filter(({ name }) => find(before, name))
  return {
    added: names(after.filter(({ name }) => !find(before, name))),
    removed: names(before.filter(({ name }) => !find(after, name))),
    edited: names(
      stayed.filter(({ name, titles, active }) => {
        const old = find(before, name)!
        return (
          !!old.active !== !!active ||
          old.titles.length !== titles.length ||
          titles.some((title) => !includes(old.titles, title))
        )
      }),
    ),
    moved: !sameList(names(before.filter(({ name }) => find(after, name))), names(stayed)),
  }
}
const differ = (before: Target[], after: Target[]) => {
  const { added, removed, edited, moved } = changes(before, after)
  return moved || added.length + removed.length + edited.length > 0
}

const joined = (base: string[], mine: string[], theirs: string[]) =>
  unique([...mine, ...theirs]).filter((title) =>
    includes(base, title) ? includes(mine, title) && includes(theirs, title) : true,
  )

/**
 * The person's unsaved edits on top of a newer version. What only one side changed is taken from
 * that side. A role that is gone in the newer version stays if the person changed it.
 */
export function rebase(base: Target[], mine: Target[], theirs: Target[]) {
  if (!differ(base, theirs)) return mine
  const edits = changes(base, mine)
  const removed = (name: string) => includes(edits.removed, name)
  const kept = mine.filter(
    ({ name }) => find(theirs, name) || includes(edits.added, name) || includes(edits.edited, name),
  )
  const rest = theirs.filter(({ name }) => !removed(name))
  const [first, second] = edits.moved ? [kept, rest] : [rest, kept]
  return [...first, ...second.filter(({ name }) => !find(first, name))].flatMap(({ name }) => {
    const [old, own, other] = [base, mine, theirs].map((list) => find(list, name))
    if (!own || !other) return [(own ?? other)!]
    const titles = joined(old?.titles ?? [], own.titles, other.titles)
    if (!titles.length && own.titles.length) return []
    // Whoever switched it has the say. An industry has no switch.
    const active = !!own.active === !!old?.active ? other.active : own.active
    return [{ name: other.name, titles, ...(active !== undefined && { active }) }]
  })
}

/** The person's lists on top of a newer version, with what either side deleted. */
export const merge = (base: Targets, mine: Targets, theirs: Targets): Targets =>
  tidy({
    roles: rebase(base.roles, mine.roles, theirs.roles),
    industries: rebase(base.industries, mine.industries, theirs.industries),
    deleted: {
      roles: joined(base.deleted.roles, mine.deleted.roles, theirs.deleted.roles),
      titles: joined(base.deleted.titles, mine.deleted.titles, theirs.deleted.titles),
      industries: joined(
        base.deleted.industries,
        mine.deleted.industries,
        theirs.deleted.industries,
      ),
    },
  })

const splice = <T>(list: T[], at: number, count: number, ...items: T[]) => [
  ...list.slice(0, at),
  ...items,
  ...list.slice(at + count),
]

type Numbers<T extends string> = Record<T, number>

/** Factors by how much they count. Equal ones keep the order they are given in. */
export const byWeight = <T extends string>(items: readonly T[], weights: Numbers<T>) =>
  [...items].sort((a, b) => weights[b] - weights[a])

/** The place of a factor. Equal ones share one, and one that does not count has none. */
export const rankOf = <T extends string>(items: readonly T[], weights: Numbers<T>, item: T) =>
  weights[item] ? 1 + items.filter((each) => weights[each] > weights[item]).length : null

/** Moves a factor to another place in the list. The numbers stay with the places. */
export function moveWeight<T extends string>(
  list: T[],
  weights: Numbers<T>,
  from: number,
  to: number,
) {
  const order = move(list, from, to)
  return {
    order,
    weights: Object.fromEntries(order.map((item, i) => [item, weights[list[i]]])) as Numbers<T>,
  }
}
