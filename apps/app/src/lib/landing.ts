import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'

const controls = 'a[href], button, input, select, textarea'

/** The item a link's `focus` names, when it is of this kind: `lead:<id>` gives the ID. */
export const focused = (focus: string | undefined, kind: string) =>
  (focus?.startsWith(kind + ':') && focus.slice(kind.length + 1)) || undefined

/** Brings an item into view and puts the keyboard on its first control. Works as a `ref`. */
export function reveal(item: HTMLElement | null) {
  if (!item) return
  item.scrollIntoView({ block: 'center' })
  const first = item.matches(controls)
    ? item
    : [...item.querySelectorAll<HTMLElement>(controls)].find((each) => !each.matches(':disabled'))
  first?.focus({ preventScroll: true })
}

/**
 * Lands on the item a Needs-you link names. `open` says whether the item still waits for the
 * person; leave it undefined until the page has read its data. It is read once for each link, so
 * settling the item afterwards raises no notice. `arrive` runs once, to open what holds the item.
 * `ref` goes on the item or its first control, and `done` asks for the "Already done" notice.
 */
export function useLanding(
  target: string | undefined,
  open: boolean | undefined,
  arrive?: () => void,
) {
  const [landed, land] = useState<{ target: string; done: boolean }>()
  if (target ? open !== undefined && landed?.target !== target : landed)
    land(target ? { target, done: !open } : undefined)
  const at = landed?.target
  const shown = useRef<string>(undefined)
  const arrived = useEffectEvent(() => arrive?.())
  useEffect(() => {
    if (at) arrived()
    else shown.current = undefined
  }, [at])
  const ref = useCallback(
    (item: HTMLElement | null) => {
      // Once for each link: an item drawn again must not take the keyboard back.
      if (!item || shown.current === at) return
      shown.current = at
      reveal(item)
    },
    [at],
  )
  return { done: !!landed?.done, ref: at ? ref : undefined }
}
