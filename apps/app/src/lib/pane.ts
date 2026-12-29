import { useCallback, useState } from 'react'

// Editor providers are keyed by job. Persist only display choices, never draft or answer text.
export function readPane(key: string) {
  try {
    return localStorage.getItem('job-applier:' + key)
  } catch {
    return null
  }
}

export function writePane(key: string, value: string) {
  try {
    if (value) localStorage.setItem('job-applier:' + key, value)
    else localStorage.removeItem('job-applier:' + key)
  } catch {
    // Private browsing and storage limits must not block editing.
  }
}

export function usePaneChoice<T extends string | boolean>(
  key: string,
  fallback: T,
  choices: readonly T[],
) {
  const [value, set] = useState<T>(() => {
    const saved = readPane(key)
    return choices.find((choice) => String(choice) === saved) ?? fallback
  })
  const choose = useCallback(
    (next: T) => {
      set(next)
      writePane(key, String(next))
    },
    [key],
  )
  return [value, choose] as const
}

export function usePaneOpen(key: string, initial: boolean) {
  return usePaneChoice(key, initial, [true, false])
}

/** Scrolls just enough that the end of a row shows, and never so far that its start is hidden. */
export function keepInView(list: Element, row: Element) {
  const [shown, at] = [list.getBoundingClientRect(), row.getBoundingClientRect()]
  const by = Math.min(at.bottom - shown.bottom, at.top - shown.top)
  if (by > 0) list.scrollTop += by
}

// Scroll offsets belong to the document, even when it moves to the other side.
export function usePaneScroll(key: string) {
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      const id = 'scroll:' + key
      let detach: (() => void) | undefined
      function bind() {
        detach?.()
        const doc = node instanceof HTMLIFrameElement ? node.contentDocument : null
        const element = doc?.scrollingElement ?? node
        if (!element) return
        const source = doc ?? element
        const top = Number(readPane(id))
        // The résumé iframe gets its scaled height in its own load handler.
        // Wait for that layout and any preview image before restoring position.
        const image = doc ? null : element.querySelector('img')
        const save = () => writePane(id, String(element.scrollTop))
        const restore = () => {
          if (Number.isFinite(top) && top > 0) element.scrollTop = top
          source.addEventListener('scroll', save, { passive: true })
        }
        let frame = 0
        if (image && !image.complete) image.addEventListener('load', restore, { once: true })
        else frame = requestAnimationFrame(restore)
        detach = () => {
          cancelAnimationFrame(frame)
          image?.removeEventListener('load', restore)
          source.removeEventListener('scroll', save)
        }
      }
      if (node instanceof HTMLIFrameElement) node.addEventListener('load', bind)
      else bind()
      return () => {
        node.removeEventListener('load', bind)
        detach?.()
      }
    },
    [key],
  )
}
