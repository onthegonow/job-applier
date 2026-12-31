import { focusManager, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef } from 'react'
import { PendingSaveContext } from './desktop'

// How pages show new data by themselves, in place of a button that read them again.

/**
 * A Mac window that comes to the front was on screen all along, so it never becomes visible
 * again. Its focus says that the person is back, and what they look at is read again.
 */
export function followWindow() {
  focusManager.setEventListener((look) => {
    const back = () => look()
    window.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => {
      window.removeEventListener('visibilitychange', back)
      window.removeEventListener('focus', back)
    }
  })
}

/**
 * Reads the open page again when the feed of work changes: a step ended, an update arrived or
 * something new waits for the person. `mark` names that state of the feed. An open document
 * keeps its own copy and follows the server by itself, so what is held for good stays as it is,
 * and nothing is read under changes that are not saved yet.
 */
export function useFollowWork(mark: string | undefined) {
  const client = useQueryClient()
  const unsaved = useContext(PendingSaveContext)
  const seen = useRef(mark)
  useEffect(() => {
    if (mark === undefined || unsaved || seen.current === mark) return
    const first = seen.current === undefined
    seen.current = mark
    if (first) return
    void client.invalidateQueries({
      predicate: ({ queryKey, observers }) =>
        queryKey[0] !== 'actions' &&
        observers.every(({ options }) => options.staleTime !== Infinity),
    })
  }, [mark, unsaved, client])
}
