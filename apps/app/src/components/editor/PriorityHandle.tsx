import { GripVertical } from 'lucide-react'
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react'
import { Button } from '@project/blocks/ui/button'
import { createPortal } from 'react-dom'
import { Card } from '@project/blocks/ui/card'
import { asI18n, m } from '@/i18n/messages'

export function PriorityHandle({
  position,
  text,
  count,
  disabled,
  sorted,
  onMove,
}: {
  text: string
  position: number
  count: number
  disabled: boolean
  sorted: boolean
  onMove: (to: number) => void
}) {
  const drag = useRef<{
    button: HTMLButtonElement
    pointer: number
    x: number
    y: number
    width: number
    target?: HTMLTableRowElement
  } | null>(null)
  const [preview, setPreview] = useState<{ x: number; y: number; width: number } | null>(null)
  const cancel = useCallback(() => {
    const current = drag.current
    if (!current) return
    drag.current = null
    current.target?.removeAttribute('data-drop')
    current.button.closest('tr')?.removeAttribute('data-dragging')
    if (current.button.hasPointerCapture(current.pointer))
      current.button.releasePointerCapture(current.pointer)
    setPreview(null)
  }, [])
  const dragging = !!preview
  useEffect(() => {
    if (!dragging) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && drag.current) {
        e.preventDefault()
        e.stopPropagation()
        cancel()
      }
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [dragging, cancel])
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const button = event.currentTarget
    const current = drag.current
    if (
      !current ||
      current.pointer !== event.pointerId ||
      !button.hasPointerCapture(event.pointerId)
    )
      return
    if (!preview && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 4) return
    setPreview({ x: event.clientX - 18, y: event.clientY - 18, width: current.width })
    button.closest('tr')?.setAttribute('data-dragging', 'true')
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('tr')
    current.target?.removeAttribute('data-drop')
    current.target = undefined
    if (!row?.dataset.rowId || row.closest('tbody') !== button.closest('tbody')) return
    if (row !== button.closest('tr')) {
      current.target = row
      row.dataset.drop = row.rowIndex < button.closest('tr')!.rowIndex ? 'before' : 'after'
    }
    const scroller = button.closest('.requirement-review')?.querySelector('.overflow-auto')
    if (scroller) {
      const bounds = scroller.getBoundingClientRect()
      if (event.clientY > bounds.bottom - 36) scroller.scrollBy(0, 20)
      if (event.clientY < bounds.top + 36) scroller.scrollBy(0, -20)
    }
  }
  const label = sorted ? m.rank__sort() : m.rank__move({ position })
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="touch-none cursor-grab active:cursor-grabbing"
        title={label}
        aria-label={label}
        disabled={disabled || count < 2}
        aria-disabled={sorted}
        onKeyDown={(e) => {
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
          const button = e.currentTarget
          const row = button.closest('tr')
          if (!row || drag.current) return
          drag.current = {
            button,
            pointer: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            width: Math.min(row.clientWidth, 480),
          }
          button.setPointerCapture(e.pointerId)
        }}
        onPointerMove={move}
        onLostPointerCapture={(e) => {
          if (drag.current?.pointer === e.pointerId) cancel()
        }}
        onPointerUp={(e) => {
          const current = drag.current
          if (!current || current.pointer !== e.pointerId) return
          const to = Number(
            current.target?.querySelector<HTMLElement>('[data-priority]')?.dataset.priority,
          )
          cancel()
          if (!sorted && !disabled && to > 0 && to <= count && to !== position) onMove(to)
        }}
        data-priority={position}
      >
        <GripVertical />
      </Button>
      {preview &&
        createPortal(
          <div
            aria-hidden="true"
            className="requirement-preview pointer-events-none fixed left-0 top-0 z-50"
            style={
              {
                '--drag-width': preview.width + 'px',
                '--drag-x': preview.x + 'px',
                '--drag-y': preview.y + 'px',
              } as CSSProperties
            }
          >
            <Card variant="drag">
              <GripVertical className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{m.job__rownum({ number: position })}</span>
              <span className="wrap-anywhere">{asI18n(text)}</span>
            </Card>
          </div>,
          document.body,
        )}
    </>
  )
}
