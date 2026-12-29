import { useEffect, useState } from 'react'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { usePendingEdit } from './desktop'
import { readDraft, useKept, writeDraft } from './draft'

/** What the person changed and is not saved yet: what it started from, and how it is now. */
type Edit<T> = { base: T; now: T }

const outdated = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 409

const alike = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** For independent fields: each one the person changed, and the newest of every other. */
export const byField = <T extends object>(base: T, mine: T, theirs: T) =>
  Object.fromEntries(
    (Object.keys(theirs) as (keyof T)[]).map((key) => [
      key,
      alike(base[key], mine[key]) ? theirs[key] : mine[key],
    ]),
  ) as T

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
        const before = client.getQueryData<View>(queryKey)
        if (!sent || !before) return
        await client.cancelQueries({ queryKey })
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
  const { mutate } = save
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
  const write = (next: T, quick = false) => {
    writeDraft(name, { base: saved(view!), now: next })
    setQuickly(quick && !hold ? next : undefined)
    if (!quick && !hold) mutate()
  }
  return {
    /** The values to show. Undefined until they were read. */
    now,
    change: (next: T, { quick = false } = {}) => {
      remember({ base: quickly && last ? last.base : now!, now: next })
      write(next, quick)
    },
    /** Takes back the last change, or row of quick ones, and nothing that came after it elsewhere. */
    undo: last && {
      run: () => {
        remember(undefined)
        write(merge(last.now, last.base, now!))
      },
    },
    retry: () => mutate(),
    /** Saves what is shown, changed or not. */
    confirm: () => {
      writeDraft(name, { base: saved(view!), now: now! })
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
