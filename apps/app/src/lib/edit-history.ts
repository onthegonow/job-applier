type Step = { key: string; old: string; next: string }

// One history per mounted document. An autosave never creates or removes a step.
export function createEditHistory() {
  const undo: Step[] = []
  const redo: Step[] = []
  return {
    peek(forward: boolean) {
      return (forward ? redo : undo).at(-1)
    },
    record(key: string, old: string, next: string) {
      if (old === next) return
      undo.push({ key, old, next })
      if (undo.length > 500) undo.shift()
      redo.length = 0
    },
    revert(forward: boolean, read: (key: string) => string | null | undefined) {
      const source = forward ? redo : undo
      const step = source.at(-1)
      if (!step) return
      const from = forward ? step.old : step.next
      if (read(step.key) !== from) return
      source.pop()
      const destination = forward ? undo : redo
      destination.push(step)
      return { key: step.key, value: forward ? step.next : step.old }
    },
    clear() {
      undo.length = redo.length = 0
    },
  }
}

export function historyShortcut(
  event: Pick<
    KeyboardEvent,
    'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'preventDefault'
  >,
  revert: (forward: boolean) => void,
) {
  if (event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return
  const key = event.key.toLowerCase()
  if (key !== 'z' && !(event.ctrlKey && key === 'y')) return
  event.preventDefault()
  revert(event.shiftKey || key === 'y')
}
