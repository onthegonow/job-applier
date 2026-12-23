import { GripVertical } from 'lucide-react'
import { useRef, type PointerEvent } from 'react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'

export function PriorityHandle({
  position,
  count,
  disabled,
  sorted,
  onMove,
}: {
  position: number
  count: number
  disabled: boolean
  sorted: boolean
  onMove: (to: number) => void
}) {
  const target = useRef<HTMLTableRowElement | null>(null)
  const clear = () => {
    target.current?.removeAttribute('data-drop')
    target.current = null
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const button = event.currentTarget
    if (!button.hasPointerCapture(event.pointerId)) return
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('tr')
    clear()
    if (!row || !row.dataset.rowId || row.closest('tbody') !== button.closest('tbody')) return
    target.current = row
    row.dataset.drop = 'true'
    const scroller = button.closest('.requirement-review')?.querySelector('.overflow-auto')
    if (scroller) {
      const bounds = scroller.getBoundingClientRect()
      if (event.clientY > bounds.bottom - 36) scroller.scrollBy(0, 20)
      if (event.clientY < bounds.top + 36) scroller.scrollBy(0, -20)
    }
  }
  const label = sorted ? m.rank__sort() : m.rank__move({ position })
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="touch-none cursor-grab active:cursor-grabbing"
      title={label}
      aria-label={label}
      disabled={disabled || count < 2}
      aria-disabled={sorted}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          clear()
          return
        }
        if (sorted || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const to =
          e.key === 'Home'
            ? 1
            : e.key === 'End'
              ? count
              : position + (e.key === 'ArrowDown' ? 1 : -1)
        if (to > 0 && to <= count && to !== position) onMove(to)
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || sorted || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={move}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onPointerUp={(e) => {
        const id = target.current?.dataset.rowId
        const to = id
          ? Number(target.current?.querySelector('[data-priority]')?.getAttribute('data-priority'))
          : 0
        clear()
        if (
          !sorted &&
          to > 0 &&
          to <= count &&
          to !== position &&
          e.currentTarget.hasPointerCapture(e.pointerId)
        )
          onMove(to)
      }}
      data-priority={position}
    >
      <GripVertical />
    </Button>
  )
}
