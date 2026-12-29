import { useEffect, useState } from 'react'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { usePendingEdit } from './desktop'
import { readDraft, useKept, writeDraft } from './draft'

/** What the person changed and is not saved yet: what it started from, and how it is now. */
type Edit<T> = { base: T; now: T }

const outdated = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 409

/**
 * Saves every change of a form by itself, one save after the other. Each save sends all that is
 * not saved yet, on top of the newest version, so ten quick changes need far fewer than ten saves
 * and a change made in the main chat stays. What could not be saved outlasts a reload of the page.
 *
 * Call `change` for one finished change: a tick, a choice, a move, or a text field that was left.
 * Never call it for each key.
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
}) {
  const client = useQueryClient()
  const edit = useKept<Edit<T>>(name)
  const [last, remember] = useState<Edit<T>>()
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
  const ready = !!view
  useEffect(() => {
    if (ready && readDraft(name)) mutate()
  }, [ready, name, mutate])
  usePendingEdit(!!edit)
  const now = view && (edit ? merge(edit.base, edit.now, saved(view)) : saved(view))
  const write = (next: T) => {
    writeDraft(name, { base: saved(view!), now: next })
    mutate()
  }
  return {
    /** The values to show. Undefined until they were read. */
    now,
    change: (next: T) => {
      remember({ base: now!, now: next })
      write(next)
    },
    /** Takes back the last change and nothing that came after it elsewhere. */
    undo: last && {
      run: () => {
        remember(undefined)
        write(merge(last.now, last.base, now!))
      },
    },
    retry: () => mutate(),
    pending: save.isPending,
    error: save.isError ? save.error : null,
  }
}
export type Autosave = Pick<
  ReturnType<typeof useAutosave<object, unknown>>,
  'undo' | 'retry' | 'pending' | 'error'
>
