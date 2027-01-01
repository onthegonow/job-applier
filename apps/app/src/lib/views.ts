import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { postingSide, shownOf, type Side, type Shown } from './comparison'
import { desktop } from './desktop'
import type { ViewName } from '../../../../packages/functions/src/schemas/app/views.schemas'

type Value = Parameters<typeof desktop.post<'/editor/views/save'>>[1]['value']

/**
 * How the person chose to see each part of the app. Read once, before the app shows anything, so
 * no page moves from one layout to another. Without an answer every view has its default.
 */
export const savedViews = queryOptions({
  queryKey: ['views'],
  queryFn: async (): Promise<Partial<Record<string, Value>>> =>
    (await desktop.post('/editor/views', {})).views,
  staleTime: Infinity,
  gcTime: Infinity,
  networkMode: 'always',
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: 2,
  retryDelay: 500,
})

/**
 * A choice about how something is shown, kept for every job and every start of the app. `read`
 * turns what was saved into a value that still works here, or the default. The second result saves
 * what the person chose. The third only shows something, as for a link, and leaves the choice alone.
 */
export function useView<T extends Value>(
  name: ViewName | undefined,
  read: (saved: Value | undefined) => T,
) {
  const client = useQueryClient()
  const [value, show] = useState(() =>
    read(name && client.getQueryData(savedViews.queryKey)?.[name]),
  )
  const { mutate } = useMutation({
    mutationFn: (input: { name: ViewName; value: Value }) =>
      desktop.post('/editor/views/save', input),
    // One after the other, so the newest choice is the one that stays. A restart of the server
    // takes a few seconds.
    scope: { id: 'view:' + name },
    networkMode: 'always',
    retry: 10,
    retryDelay: 1000,
  })
  const choose = useCallback(
    (next: T) => {
      show(next)
      if (!name) return
      client.setQueryData(savedViews.queryKey, (all) => ({ ...all, [name]: next }))
      mutate({ name, value: next })
    },
    [client, mutate, name],
  )
  return [value, choose, show] as const
}

export const useViewChoice = <T extends string | boolean>(
  name: ViewName,
  fallback: T,
  choices: readonly T[],
) => useView<T>(name, (saved) => choices.find((choice) => choice === saved) ?? fallback)

export const useViewOpen = (name: ViewName, fallback: boolean) =>
  useViewChoice(name, fallback, [true, false])

/** For a choice among what is there at the moment. Whoever shows it checks that it still is. */
export const useViewText = (name: ViewName, fallback: string) =>
  useView<string>(name, (saved) => (typeof saved === 'string' ? saved : fallback))

/** Where a document shows its job posting. It is kept apart for the résumé and the letter. */
export function usePostingView(step: 'resume' | 'letter') {
  const [shown, showParts] = useViewChoice<Shown>(`${step}:shown`, 'both', [
    'both',
    'document',
    'posting',
  ])
  const [side, place] = useViewChoice<Side>(`${step}:posting-side`, 'left', ['left', 'right'])
  /** Saves what the person changed between two arrangements. One without the posting is a job's own. */
  const keep = (next: Parameters<typeof shownOf>[0], before: typeof next) => {
    const at = postingSide(next)
    if (!at) return
    if (at !== postingSide(before)) place(at)
    const parts = shownOf(next)
    if (parts && parts !== shownOf(before)) showParts(parts)
  }
  return { view: { shown, side }, keep }
}
