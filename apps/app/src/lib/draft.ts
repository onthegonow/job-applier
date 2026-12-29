import { useSyncExternalStore } from 'react'

const prefix = 'job-applier:draft:'
const drafts = new Map<string, unknown>()
const readers = new Set<() => void>()

function read(key: string) {
  if (!drafts.has(key)) {
    let kept: unknown
    try {
      kept = JSON.parse(sessionStorage.getItem(prefix + key) ?? 'null') ?? undefined
    } catch {
      // Without storage a draft lasts as long as the page.
    }
    drafts.set(key, kept)
  }
  return drafts.get(key)
}

function write(key: string, draft: object | undefined) {
  drafts.set(key, draft)
  try {
    if (draft) sessionStorage.setItem(prefix + key, JSON.stringify(draft))
    else sessionStorage.removeItem(prefix + key)
  } catch {
    // The draft still counts for this page.
  }
  for (const changed of readers) changed()
}

function subscribe(changed: () => void) {
  readers.add(changed)
  return () => void readers.delete(changed)
}

/** What is left of a draft once `sent` was saved: the fields changed again in the meantime. */
export function unsent<T extends object>(draft: Partial<T> | undefined, sent: Partial<T>) {
  const left = Object.entries(draft ?? {}).filter(
    ([name, value]) => value !== sent[name as keyof T],
  )
  return left.length ? (Object.fromEntries(left) as Partial<T>) : undefined
}

/**
 * The fields the person changed and has not saved. They outlast a reload of the page, until the
 * window closes. Show `{ ...saved, ...draft }`, so a refetch never replaces what was typed.
 */
export function useDraft<T extends object>(key: string) {
  const draft = useSyncExternalStore(
    subscribe,
    () => read(key) as Partial<T> | undefined,
    () => undefined,
  )
  return {
    draft,
    edit: (change: Partial<T>) => write(key, { ...(read(key) as Partial<T>), ...change }),
    /** Call this once `sent` was saved. */
    saved: (sent: Partial<T>) => write(key, unsent<T>(read(key) as Partial<T>, sent)),
  }
}
