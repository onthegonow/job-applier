import { useRef, type PointerEvent, type MouseEvent } from 'react'
import type { Table, Column, Header } from '@tanstack/react-table'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { clampWidth, moveColumn, orderedColumns } from '@/lib/table-layout'

export function columnName<T>(column: Column<T>) {
  return typeof column.columnDef.header === 'string' ? column.columnDef.header : column.id
}

export function pinOffset<T>(column: Column<T>) {
  const side = column.getIsPinned()
  if (!side) return
  return (side === 'left' ? column.getStart('left') : column.getAfter('right')) + 'px'
}

function sizeColumn<T>(table: Table<T>, column: Column<T>, width: number) {
  table.setColumnSizing((prev) => ({ ...prev, [column.id]: clampWidth(column, width) }))
}

export function fitColumns<T>(table: Table<T>, container: HTMLElement | null, id?: string) {
  const canvas = document.createElement('canvas').getContext('2d')
  const grid = container?.querySelector('table')
  if (!grid || !canvas) return
  const widths: Record<string, number> = {}
  const cells = Array.from(grid.querySelectorAll<HTMLElement>('tbody td[data-column]'))
  if (cells[0]) {
    const style = getComputedStyle(cells[0])
    canvas.font = style.fontSize + ' ' + style.fontFamily
  }
  for (const column of table.getVisibleLeafColumns()) {
    if (id && column.id !== id) continue
    if (!column.getCanHide()) {
      widths[column.id] = column.columnDef.size!
      continue
    }
    let width = canvas.measureText(columnName(column)).width + 52
    for (const cell of cells) {
      if (cell.dataset.column !== column.id) continue
      width = Math.max(width, canvas.measureText(cell.innerText).width + 36)
    }
    widths[column.id] = clampWidth(column, Math.min(560, width))
  }
  table.setColumnSizing((prev) => ({ ...prev, ...widths }))
}

export function useColumnDrag<T>(table: Table<T>) {
  type HeaderEvent = PointerEvent<HTMLTableCellElement>
  const drag = useRef<{ pointer: number; start: number; target?: HTMLElement } | null>(null)
  const moved = useRef(false)
  function clear() {
    if (drag.current?.target) delete drag.current.target.dataset.drop
    drag.current = null
  }
  function track(event: HeaderEvent) {
    const state = drag.current
    if (!state || state.pointer !== event.pointerId) return
    if (!moved.current && Math.abs(event.clientX - state.start) < 5) return
    moved.current = true
    const head = event.currentTarget
    const scroller = head.closest('[data-slot="table-container"]')
    if (scroller) {
      const bounds = scroller.getBoundingClientRect()
      if (event.clientX < bounds.left + 18) scroller.scrollLeft -= 16
      if (event.clientX > bounds.right - 18) scroller.scrollLeft += 16
    }
    const cell = document
      .elementFromPoint(event.clientX, head.getBoundingClientRect().top + 8)
      ?.closest<HTMLElement>('th[data-column]')
    if (state.target) delete state.target.dataset.drop
    state.target = cell && cell.parentElement === head.parentElement ? cell : undefined
    if (state.target) state.target.dataset.drop = 'true'
    return state.target?.dataset.column
  }
  return (column: Column<T>) => ({
    'data-column': column.id,
    onPointerDown: (event: HeaderEvent) => {
      moved.current = false
      const el = event.target as Element
      if (
        !event.isPrimary ||
        event.button !== 0 ||
        el.closest('input,select,[role="separator"],[role="checkbox"]')
      )
        return
      const handle = el.closest('button') ?? event.currentTarget
      handle.setPointerCapture(event.pointerId)
      drag.current = { pointer: event.pointerId, start: event.clientX }
    },
    onPointerMove: track,
    onPointerUp: (event: HeaderEvent) => {
      const target = track(event)
      clear()
      if (target) moveColumn(table, column.id, target)
    },
    onLostPointerCapture: clear,
    onClickCapture: (event: MouseEvent) => {
      if (moved.current && event.detail > 0) {
        event.stopPropagation()
        event.preventDefault()
      }
    },
  })
}

export function ResizeHandle<T>({
  table,
  header,
}: {
  table: Table<T>
  header: Header<T, unknown>
}) {
  const column = header.column
  const title = m.table__resize({ name: columnName(column) })
  const resize = header.getResizeHandler()
  return (
    <Button
      variant="navigation"
      size="resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={title}
      title={title}
      aria-valuenow={Math.round(column.getSize())}
      aria-valuemin={column.columnDef.minSize}
      aria-valuemax={column.columnDef.maxSize}
      data-resizing={column.getIsResizing() || undefined}
      onMouseDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        resize(event)
      }}
      onTouchStart={resize}
      onDoubleClick={(event) =>
        fitColumns(table, event.currentTarget.closest('table')?.parentElement ?? null, column.id)
      }
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          column.resetSize()
          return
        }
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
        event.preventDefault()
        const delta = event.key === 'ArrowRight' ? 1 : -1
        sizeColumn(table, column, column.getSize() + delta * (event.shiftKey ? 1 : 10))
      }}
    />
  )
}

export function ColumnTools<T>({ table, column }: { table: Table<T>; column: Column<T> }) {
  const name = columnName(column)
  const list = orderedColumns(table).filter((c) => c.getIsVisible() || c.id === column.id)
  const i = list.indexOf(column)
  const width = Math.round(column.getSize())
  return (
    <div className="flex items-center gap-1">
      {([-1, 1] as const).map((step) => {
        const target = list[i + step]
        const label = step === -1 ? m.table__moveLeft({ name }) : m.table__moveRight({ name })
        return (
          <Button
            key={step}
            size="icon-sm"
            variant="ghost"
            title={label}
            aria-label={label}
            disabled={!target}
            onClick={() => moveColumn(table, column.id, target.id)}
          >
            {step === -1 ? <ArrowLeft /> : <ArrowRight />}
          </Button>
        )
      })}
      <Input
        key={width}
        className="w-20"
        type="number"
        defaultValue={width}
        min={column.columnDef.minSize}
        max={column.columnDef.maxSize}
        title={m.table__width({ name })}
        aria-label={m.table__width({ name })}
        onBlur={(event) => {
          const value = event.currentTarget.valueAsNumber
          const next = Number.isFinite(value) ? clampWidth(column, value) : width
          event.currentTarget.value = String(next)
          if (next !== width) sizeColumn(table, column, next)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.currentTarget.value = String(width)
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
        }}
      />
      <NativeSelect
        size="sm"
        aria-label={m.table__pin({ name })}
        value={column.getIsPinned() || 'none'}
        onChange={(event) => {
          const side = event.currentTarget.value
          column.pin(side === 'left' || side === 'right' ? side : false)
        }}
      >
        <NativeSelectOption value="none">{m.table__unpinned()}</NativeSelectOption>
        <NativeSelectOption value="left">{m.table__pinLeft()}</NativeSelectOption>
        <NativeSelectOption value="right">{m.table__pinRight()}</NativeSelectOption>
      </NativeSelect>
    </div>
  )
}
