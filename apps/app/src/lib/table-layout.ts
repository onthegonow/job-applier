import type { ColumnPinningState, ColumnSizingState, Table, Column } from '@tanstack/react-table'

export type Layout = {
  columnOrder: string[]
  columnPinning: ColumnPinningState
  columnSizing: ColumnSizingState
}

// Keep saved layouts usable when the imported tracker gains or loses columns.
export function readLayout(raw: string | null, ids: string[]): Layout {
  let saved: Partial<Layout> = {}
  try {
    saved = JSON.parse(raw || '{}') ?? {}
  } catch {
    /* Ignore damaged preferences. */
  }
  const valid = (list: unknown) =>
    Array.isArray(list) ? [...new Set(list.filter((id): id is string => ids.includes(id)))] : []
  const left = valid(saved.columnPinning?.left)
  const right = valid(saved.columnPinning?.right).filter((id) => !left.includes(id))
  const columnSizing: ColumnSizingState = {}
  for (const id of ids) {
    const size = saved.columnSizing?.[id]
    if (typeof size === 'number' && Number.isFinite(size) && size > 0) columnSizing[id] = size
  }
  return { columnOrder: valid(saved.columnOrder), columnPinning: { left, right }, columnSizing }
}

export function orderedColumns<T>(table: Table<T>) {
  return [
    ...table.getLeftLeafColumns(),
    ...table.getCenterLeafColumns(),
    ...table.getRightLeafColumns(),
  ]
}

// TanStack tracks pinned columns separately. Moving across a boundary adopts the target's side.
export function moveColumn<T>(table: Table<T>, from: string, to: string) {
  const columns = orderedColumns(table)
  const start = columns.findIndex((c) => c.id === from)
  const end = columns.findIndex((c) => c.id === to)
  if (start < 0 || end < 0 || start === end) return
  const side = columns[end].getIsPinned()
  columns.splice(end, 0, ...columns.splice(start, 1))
  table.setColumnOrder(columns.map((c) => c.id))
  const pinned = (key: 'left' | 'right') =>
    columns.filter((c) => (c.id === from ? side : c.getIsPinned()) === key).map((c) => c.id)
  table.setColumnPinning({ left: pinned('left'), right: pinned('right') })
}

export function clampWidth<T>(column: Column<T>, width: number) {
  return Math.max(
    column.columnDef.minSize ?? 72,
    Math.min(column.columnDef.maxSize ?? 1200, Math.round(width)),
  )
}
