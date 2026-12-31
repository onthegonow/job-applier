import { GripVertical } from 'lucide-react'
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { createPortal } from 'react-dom'
import { Card } from '@project/blocks/ui/card'
import { asI18n, m } from '@/i18n/messages'

/** What can be dragged: a table row or a list item. */
const row = 'tr, [data-slot="item"]'
const positionOf = (element: Element) =>
  Number(element.querySelector<HTMLElement>('[data-priority]')?.dataset.priority)

export function PriorityHandle({
  position,
  text,
  count,
  disabled = false,
  sorted = false,
  label = sorted ? m.rank__sort() : m.rank__move({ position }),
  size = 'icon-sm',
  focusId,
  onMove,
  onGroup,
  onStep = (by) => onMove(position + by),
}: {
  text: string
  position: number
  count: number
  disabled?: boolean
  sorted?: boolean
  label?: I18nString
  size?: 'icon-sm' | 'icon-xs'
  /** Finds the handle again after the row has moved. */
  focusId?: string
  onMove: (to: number) => void
  /** For a drop on the heading of a group. */
  onGroup?: (name: string) => void
  /** For the arrow keys, where one step is more than the next position. */
  onStep?: (by: -1 | 1) => void
}) {
  const drag = useRef<{
    button: HTMLButtonElement
    pointer: number
    x: number
    y: number
    width: number
    target?: HTMLElement
  } | null>(null)
  const [preview, setPreview] = useState<{ x: number; y: number; width: number } | null>(null)
  const cancel = useCallback(() => {
    const current = drag.current
    if (!current) return
    drag.current = null
    current.target?.removeAttribute('data-drop')
    current.button.closest(row)?.removeAttribute('data-dragging')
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
    const own = button.closest(row)!
    own.setAttribute('data-dragging', 'true')
    const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(row)
    current.target?.removeAttribute('data-drop')
    current.target = undefined
    if (!over || over.parentElement !== own.parentElement) return
    const to = positionOf(over)
    if (to && over !== own) {
      current.target = over
      over.dataset.drop = to < position ? 'before' : 'after'
    } else if (onGroup && over.dataset.group) {
      current.target = over
      over.dataset.drop = 'after'
    }
    const scroller = button.closest('[data-slot="table-container"]')
    if (scroller) {
      const bounds = scroller.getBoundingClientRect()
      if (event.clientY > bounds.bottom - 36) scroller.scrollBy(0, 20)
      const top = bounds.top + (scroller.querySelector('thead')?.offsetHeight ?? 0)
      if (event.clientY < top + 36) scroller.scrollBy(0, -20)
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        size={size}
        data-focus={focusId}
        className="touch-none cursor-grab active:cursor-grabbing"
        title={label}
        aria-label={label}
        disabled={disabled || count < 2}
        aria-disabled={sorted}
        onKeyDown={(e) => {
          if (sorted || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
          e.preventDefault()
          const by = e.key === 'ArrowDown' ? 1 : -1
          const to = e.key === 'Home' ? 1 : e.key === 'End' ? count : position + by
          if (to < 1 || to > count || to === position) return
          if (e.key.startsWith('Arrow')) onStep(by)
          else onMove(to)
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || sorted || !e.isPrimary) return
          const button = e.currentTarget
          const own = button.closest(row)
          if (!own || drag.current) return
          drag.current = {
            button,
            pointer: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            width: Math.min(own.clientWidth, 480),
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
          const to = current.target ? positionOf(current.target) : 0
          const group = current.target?.dataset.group
          cancel()
          if (group && !sorted && !disabled) onGroup?.(group)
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
