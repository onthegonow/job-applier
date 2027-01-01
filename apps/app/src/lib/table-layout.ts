import type {
  Column,
  ColumnFiltersState,
  ColumnPinningState,
  ColumnSizingState,
  SortingState,
  Table,
  VisibilityState,
} from '@tanstack/react-table'

export type Layout = {
  columnOrder: string[]
  columnPinning: ColumnPinningState
  columnSizing: ColumnSizingState
}
/** All that a person can arrange in a table. What they search for is not part of it. */
export type TableView = Layout & {
  columnVisibility: VisibilityState
  columnFilters: ColumnFiltersState
  sorting: SortingState
  /** Whether the row with a filter for each column is open. */
  filters: boolean
}

const parts = <T>(saved: unknown): { [K in keyof T]?: unknown } =>
  saved && typeof saved === 'object' ? saved : {}

/** A saved view, without the columns that are gone. New columns are shown as by default. */
export function readTable(
  from: unknown,
  ids: string[],
  initial: Pick<TableView, 'columnVisibility' | 'sorting'>,
): TableView {
  const saved = parts<TableView>(from)
  const listed = <T extends { id: string }>(list: unknown, valid: (item: T) => boolean) =>
    Array.isArray(list)
      ? list.filter((item): item is T => ids.includes(item?.id) && valid(item))
      : undefined
  const visible = Object.entries(parts<VisibilityState>(saved.columnVisibility)).filter(
    (entry): entry is [string, boolean] => ids.includes(entry[0]) && typeof entry[1] === 'boolean',
  )
  return {
    ...readLayout(from, ids),
    columnVisibility: { ...initial.columnVisibility, ...Object.fromEntries(visible) },
    sorting:
      listed<SortingState[number]>(saved.sorting, ({ desc }) => typeof desc === 'boolean') ??
      initial.sorting,
    columnFilters:
      listed<ColumnFiltersState[number]>(
        saved.columnFilters,
        ({ value }) => typeof value === 'string',
      ) ?? [],
    filters: saved.filters === true,
  }
}

// Keep saved layouts usable when the imported tracker gains or loses columns.
export function readLayout(from: unknown, ids: string[]): Layout {
  const saved = parts<Layout>(from)
  const valid = (list: unknown) =>
    Array.isArray(list) ? [...new Set(list.filter((id): id is string => ids.includes(id)))] : []
  const pinned = parts<ColumnPinningState>(saved.columnPinning)
  const sizes = parts<ColumnSizingState>(saved.columnSizing)
  const left = valid(pinned.left)
  const right = valid(pinned.right).filter((id) => !left.includes(id))
  const columnSizing: ColumnSizingState = {}
  for (const id of ids) {
    const size = sizes[id]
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
