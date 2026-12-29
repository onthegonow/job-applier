import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { I18nString } from '@pikku/react'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { m } from '@/i18n/messages'
import { usePendingEdit } from './desktop'
import { readDraft, useKept, writeDraft } from './draft'

/** What the person changed and is not saved yet: what it started from, and how it is now. */
type Edit<T> = { base: T; now: T }

const outdated = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 409

/** What the person can read when the page itself refuses, shown as the server's own refusals are. */
export const refusal = (text: I18nString) =>
  Object.assign(new Error(text), { name: 'ConflictError' })

export const alike = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** For independent fields: each one the person changed, and the newest of every other. */
export const byField = <T extends object>(base: T, mine: T, theirs: T) =>
  Object.fromEntries(
    (Object.keys(theirs) as (keyof T)[]).map((key) => [
      key,
      alike(base[key], mine[key]) ? theirs[key] : mine[key],
    ]),
  ) as T

/** Only the fields that are not saved yet, so a save leaves the other ones alone. */
export const unlike = <T extends object>(now: T, before: T) =>
  Object.fromEntries(
    Object.entries(now).filter(([key, value]) => !alike(value, before[key as keyof T])),
  ) as Partial<T>

/** How long the person has to stop before one save takes all of a row of quick changes. */
const pause = 600

/**
 * Saves every change of a form by itself, one save after the other. Each save sends all that is
 * not saved yet, on top of the newest version, so ten quick changes need far fewer than ten saves
 * and a change made in the main chat stays. What could not be saved outlasts a reload of the page.
 *
 * Call `change` for one finished change: a tick, a choice, a move, or a text field that was left.
 * Never call it for each key. Quick presses that follow each other are one change: give `quick`.
 */
export function useAutosave<T extends object, View>({
  name,
  queryKey,
  view,
  read,
  saved,
  merge,
  send,
  onSaved,
  hold = false,
}: {
  /** Names the unsaved changes. No two forms share one. */
  name: string
  queryKey: QueryKey
  view: View | undefined
  read: () => Promise<View>
  /** The saved values in a view. */
  saved: (view: View) => T
  /** The changes from `base` to `mine`, on top of `theirs`. */
  merge: (base: T, mine: T, theirs: T) => T
  send: (now: T, view: View) => Promise<View>
  onSaved?: () => void
  /**
   * Keeps the changes and saves none until `confirm`. For the first time, when one change would
   * make the whole step count as answered.
   */
  hold?: boolean
}) {
  const client = useQueryClient()
  const edit = useKept<Edit<T>>(name)
  const [last, remember] = useState<Edit<T>>()
  // The newest of a row of quick changes, until they pause.
  const [quickly, setQuickly] = useState<T>()
  const save = useMutation({
    // One scope is one queue: the next save waits for the one before it, then sends what is left.
    scope: { id: 'autosave:' + name },
    // The app's own server needs no internet.
    networkMode: 'always',
    mutationFn: async () => {
      for (let tries = 3; ; tries--) {
        const sent = readDraft(name) as Edit<T> | undefined
        if (!sent) return
        await client.cancelQueries({ queryKey })
        // A form that was closed may have taken its view with it.
        const before =
          client.getQueryData<View>(queryKey) ??
          (await client.fetchQuery<View>({ queryKey, queryFn: read }))
        try {
          const next = await send(merge(sent.base, sent.now, saved(before)), before)
          await client.cancelQueries({ queryKey })
          client.setQueryData<View>(queryKey, next)
        } catch (error) {
          if (!tries || !outdated(error)) throw error
          // It was changed elsewhere, and nothing was saved. Read that, then save on top of it.
          await client.fetchQuery({ queryKey, queryFn: read, staleTime: 0 })
          continue
        }
        const later = readDraft(name) as Edit<T> | undefined
        writeDraft(
          name,
          later && later.now !== sent.now ? { base: sent.now, now: later.now } : undefined,
        )
        return onSaved?.()
      }
    },
  })
  const { mutate, mutateAsync } = save
  // What a reload of the page cut off.
  const ready = !!view && !hold
  useEffect(() => {
    if (!ready) return
    const rest = () => {
      if (readDraft(name)) mutate()
    }
    rest()
    // The page can be closed before a pause.
    return rest
  }, [ready, name, mutate])
  useEffect(() => {
    if (!quickly) return
    // pikku-allow-timer: Runs in the page, not in a function. The effect clears it.
    const timer = setTimeout(() => {
      setQuickly(undefined)
      mutate()
    }, pause)
    return () => clearTimeout(timer)
  }, [quickly, mutate])
  usePendingEdit(!!edit)
  const now = view && (edit ? merge(edit.base, edit.now, saved(view)) : saved(view))
  /** The newest of all, also for a caller that was drawn before the last change. */
  const latest = () => {
    const newest = client.getQueryData<View>(queryKey) ?? view!
    const kept = readDraft(name) as Edit<T> | undefined
    return {
      base: saved(newest),
      now: kept ? merge(kept.base, kept.now, saved(newest)) : saved(newest),
    }
  }
  const write = (next: T, quick = false) => {
    writeDraft(name, { base: latest().base, now: next })
    setQuickly(quick && !hold ? next : undefined)
    if (!quick && !hold) mutate()
  }
  return {
    /** The values to show. Undefined until they were read. */
    now,
    change: (to: (now: T) => T, { quick = false } = {}) => {
      const { now: before } = latest()
      const next = to(before)
      remember({ base: quickly && last ? last.base : before, now: next })
      write(next, quick)
    },
    /** Takes back the last change, or row of quick ones, and nothing that came after it elsewhere. */
    undo: last && {
      run: () => {
        remember(undefined)
        write(merge(last.now, last.base, latest().now))
      },
    },
    retry: () => mutate(),
    /** Waits until all is saved and gives what is saved then, or throws. For what builds on it. */
    flush: async () => {
      await mutateAsync()
      return client.getQueryData<View>(queryKey) ?? read()
    },
    /** Saves what is shown, changed or not. */
    confirm: () => {
      writeDraft(name, latest())
      mutate()
    },
    pending: save.isPending || !!quickly,
    error: save.isError ? save.error : null,
  }
}
export type Autosave = Pick<
  ReturnType<typeof useAutosave<object, unknown>>,
  'undo' | 'retry' | 'pending' | 'error'
>

/** What is in a field, and whether that is saved. */
type Typed = { text: string; done: boolean }
/** How long the person has to stop typing before the text is saved. */
const typingPause = 1000

/**
 * What is typed in the text fields of such a form. It is saved when the typing pauses and when the
 * field is left, never for each key. `commit` saves the text of a field, or says why it cannot:
 * then the text stays in its field, and the other fields are saved.
 *
 * Give `whole` where half of a value would pass for a whole one, as in an address. It is then only
 * saved when the field is left. Give `ready` where the form is drawn before its values were read.
 */
export function useTyped<Field extends string>(
  name: string,
  commit: (field: Field, text: string) => I18nString | undefined,
  { whole = false, ready = true } = {},
) {
  type All = Partial<Record<Field, Typed>>
  const all: All = useKept<All>(name) ?? {}
  const [problems, explain] = useState<Partial<Record<Field, I18nString>>>({})
  const write = (field: Field, typed: Typed | undefined) => {
    const { [field]: _, ...rest } = (readDraft(name) ?? {}) as Record<Field, Typed>
    const next = typed ? { ...rest, [field]: typed } : rest
    writeDraft(name, Object.keys(next).length ? next : undefined)
  }
  // The text itself is only replaced by what was saved once the field is left, never under the caret.
  const settle = (field: Field, left: boolean) => {
    const typed = (readDraft(name) as All | undefined)?.[field]
    if (!typed) return true
    const problem = typed.done ? undefined : commit(field, typed.text)
    explain((before) => ({ ...before, [field]: problem }))
    write(field, left && !problem ? undefined : { ...typed, done: !problem })
    return !problem
  }
  const settleAll = (left: boolean) =>
    (Object.keys(readDraft(name) ?? {}) as Field[])
      .map((field) => settle(field, left))
      .every(Boolean)
  const newest = useRef(settleAll)
  useLayoutEffect(() => {
    newest.current = settleAll
  })
  // What a reload or a closed form cut off.
  useEffect(() => {
    if (whole || !ready) return
    newest.current(true)
    return () => void newest.current(true)
  }, [whole, ready])
  const waiting = JSON.stringify(
    Object.entries<Typed | undefined>(all).filter(([, typed]) => typed && !typed.done),
  )
  const open = waiting !== '[]'
  useEffect(() => {
    if (!open || whole || !ready) return
    // pikku-allow-timer: Runs in the page, not in a function. The effect clears it.
    const timer = setTimeout(() => newest.current(false), typingPause)
    return () => clearTimeout(timer)
  }, [open, waiting, whole, ready])
  usePendingEdit(open)
  return {
    problems,
    /** The text to show, over the one that is saved. */
    text: (field: Field, kept: string) => all[field]?.text ?? kept,
    type: (field: Field, text: string) => write(field, { text, done: false }),
    leave: (field: Field) => void settle(field, true),
    /** Hands every text on to the form, before something builds on it. Throws when one is refused. */
    settle: () => {
      if (!settleAll(true)) throw refusal(m.targets__fixFirst())
    },
  }
}
