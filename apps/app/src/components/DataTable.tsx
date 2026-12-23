import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getGroupedRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
  type ColumnFiltersState,
} from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3, ListFilter } from 'lucide-react'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@project/blocks/ui/table'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Label } from '@project/blocks/ui/label'
import { Input } from '@project/blocks/ui/input'
import { Button } from '@project/blocks/ui/button'
import { m, asI18n } from '@/i18n/messages'

export function DataTable<T>({
  rows,
  columns,
  label,
  initialSorting = [],
  selection,
  groupBy,
  firstGroup,
  onRowSelect,
  selectedRow,
  getRowId,
  remember,
  hidden = [],
  striped,
  unpaged = false,
}: {
  striped?: boolean
  unpaged?: boolean
  hidden?: string[]
  remember?: string
  rows: T[]
  columns: ColumnDef<T>[]
  label: string
  groupBy?: string
  firstGroup?: string
  selection?: {
    label: (row: T) => string
    actions: (selected: T[], clear: () => void) => ReactNode
    disabled?: boolean
  }
  onRowSelect?: (row: T) => void
  selectedRow?: T
  initialSorting?: SortingState
  getRowId?: (row: T, index: number) => string
}) {
  const [restored] = useState<{
    globalFilter?: string
    columnFilters?: ColumnFiltersState
    sorting?: SortingState
    open?: boolean
  }>(() => {
    try {
      return remember ? JSON.parse(sessionStorage.getItem(remember) ?? '{}') : {}
    } catch {
      return {}
    }
  })
  const [customize, toggle] = useState(false)
  const [visibilityKey] = useState(() => remember && 'job-applier:columns:' + remember)
  const [initialVisibility] = useState<VisibilityState>(() => {
    const defaults = Object.fromEntries(hidden.map((id) => [id, false]))
    try {
      const saved = visibilityKey && localStorage.getItem(visibilityKey)
      return saved ? JSON.parse(saved) : defaults
    } catch {
      return defaults
    }
  })
  const [filters, show] = useState(restored.open ?? false)
  const grouping = useMemo(() => (groupBy ? [groupBy] : []), [groupBy])
  const table = useReactTable({
    state: { grouping },
    groupedColumnMode: false,
    autoResetExpanded: false,
    enableRowSelection: !!selection,
    getGroupedRowModel: getGroupedRowModel(),
    // Sort the jobs within each group. Only jobs count towards the page size,
    // so a section heading always appears beside its first visible job.
    getExpandedRowModel: (instance) => () => {
      const model = instance.getPreExpandedRowModel()
      if (!instance.getState().grouping.length) return model
      const groups = [...model.rows].sort(
        (a, b) =>
          Number(b.groupingValue === firstGroup) - Number(a.groupingValue === firstGroup) ||
          String(a.groupingValue).localeCompare(String(b.groupingValue)),
      )
      return { ...model, rows: groups.flatMap((group) => group.subRows) }
    },
    data: rows,
    columns,
    getRowId,
    initialState: {
      columnVisibility: initialVisibility,
      globalFilter: restored.globalFilter ?? '',
      columnFilters: restored.columnFilters ?? [],
      sorting: restored.sorting ?? initialSorting,
      pagination: { pageIndex: 0, pageSize: 20 },
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: unpaged ? undefined : getPaginationRowModel(),
    defaultColumn: { filterFn: 'includesString', sortingFn: 'alphanumeric', sortDescFirst: false },
    getColumnCanGlobalFilter: (column) => !!column.accessorFn,
    globalFilterFn: 'includesString',
    autoResetPageIndex: false,
  })
  const current = table.getState(),
    filtered = table.getFilteredRowModel().rows.length
  const { sorting, columnFilters, globalFilter } = current
  useEffect(() => {
    if (!remember) return
    try {
      sessionStorage.setItem(
        remember,
        JSON.stringify({ sorting, columnFilters, globalFilter, open: filters }),
      )
    } catch {
      // Filters still work in memory if storage is disabled.
    }
  }, [remember, sorting, columnFilters, globalFilter, filters])
  useEffect(() => {
    if (!visibilityKey) return
    try {
      localStorage.setItem(visibilityKey, JSON.stringify(current.columnVisibility))
    } catch {
      // Keep the table usable without persistent preferences.
    }
  }, [visibilityKey, current.columnVisibility])
  const model = table.getRowModel()
  const selected = selection ? table.getFilteredSelectedRowModel().rows : []
  const page = current.pagination.pageIndex + 1
  const pages = unpaged ? 1 : Math.max(1, table.getPageCount())
  return (
    <div className="min-w-0 space-y-2">
      <div data-table-tools className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-56"
          aria-label={m.table__search({ label })}
          placeholder={m.table__find()}
          value={current.globalFilter ?? ''}
          onChange={(event) => {
            table.setGlobalFilter(event.target.value)
            table.firstPage()
          }}
        />
        <Button
          size="sm"
          variant="outline"
          title={m.table__filters()}
          aria-expanded={filters}
          onClick={() => show(!filters)}
        >
          <ListFilter />
          <span>{m.table__filters()}</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          title={m.table__columns()}
          aria-expanded={customize}
          onClick={() => toggle(!customize)}
        >
          <Columns3 />
          <span>{m.table__columns()}</span>
        </Button>
        {(current.globalFilter ||
          current.columnFilters.length > 0 ||
          current.sorting.length > 0) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              table.resetSorting(true)
              table.setGlobalFilter('')
              table.resetColumnFilters(true)
              table.firstPage()
            }}
          >
            {m.table__reset()}
          </Button>
        )}
        {selection?.actions(
          selected.map((row) => row.original),
          () => {
            table.resetRowSelection()
            table.firstPage()
          },
        )}
        {!!selected.length && (
          <span className="text-sm font-medium" aria-live="polite">
            {m.table__selected({ count: selected.length })}
          </span>
        )}
        <span className="ms-auto text-xs text-muted-foreground" aria-live="polite">
          {m.table__count({ visible: filtered, total: rows.length })}
        </span>
      </div>
      {customize && (
        <div
          role="group"
          aria-label={m.table__columns()}
          className="space-y-3 rounded-lg border bg-muted/40 p-3"
        >
          <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
            {table.getAllLeafColumns().map((column) => {
              const name =
                typeof column.columnDef.header === 'string' ? column.columnDef.header : column.id
              return (
                <Label key={column.id}>
                  <Checkbox
                    checked={column.getIsVisible()}
                    disabled={
                      !column.getCanHide() ||
                      (column.getIsVisible() && table.getVisibleLeafColumns().length === 1)
                    }
                    onCheckedChange={(v) => {
                      if (v !== true) column.setFilterValue(undefined)
                      column.toggleVisibility(v === true)
                      table.firstPage()
                    }}
                  />
                  {asI18n(name)}
                </Label>
              )
            })}
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => table.setColumnVisibility({})}>
              {m.table__all()}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                table.setColumnVisibility(Object.fromEntries(hidden.map((id) => [id, false])))
                table.setColumnFilters((prev) => prev.filter((f) => !hidden.includes(f.id)))
                table.firstPage()
              }}
            >
              {m.table__default()}
            </Button>
          </div>
        </div>
      )}
      <Table aria-label={label}>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {selection && (
                <TableHead className="w-8">
                  <Checkbox
                    aria-label={m.table__selectAll()}
                    disabled={selection.disabled || !filtered}
                    checked={
                      selected.length === 0
                        ? false
                        : selected.length === filtered
                          ? true
                          : 'indeterminate'
                    }
                    onCheckedChange={(value) => table.toggleAllRowsSelected(value === true)}
                  />
                </TableHead>
              )}
              {group.headers.map((header) => {
                const column = header.column,
                  sorted = column.getIsSorted()
                const name =
                  typeof column.columnDef.header === 'string' ? column.columnDef.header : column.id
                const filter = column.getFilterValue()
                const heading = flexRender(column.columnDef.header, header.getContext())
                const Icon =
                  sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown
                return (
                  <TableHead
                    key={header.id}
                    aria-sort={
                      sorted === 'asc'
                        ? 'ascending'
                        : sorted === 'desc'
                          ? 'descending'
                          : column.getCanSort()
                            ? 'none'
                            : undefined
                    }
                  >
                    {column.getCanSort() ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={m.table__sort({ name })}
                        onClick={(event) => {
                          column.getToggleSortingHandler()?.(event)
                          table.firstPage()
                        }}
                      >
                        <span>{heading}</span>
                        <Icon />
                      </Button>
                    ) : (
                      heading
                    )}
                    {filters && column.getCanFilter() && (
                      <Input
                        className="mb-2 min-w-24"
                        value={typeof filter === 'string' ? filter : ''}
                        aria-label={m.table__filter({ name })}
                        placeholder={asI18n(name)}
                        onChange={(event) => {
                          column.setFilterValue(event.currentTarget.value)
                          table.firstPage()
                        }}
                      />
                    )}
                  </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {model.rows.map((row, index) => {
            const heading =
              row.parentId && model.rows[index - 1]?.parentId !== row.parentId
                ? model.rowsById[row.parentId]
                : undefined
            const groupLabel =
              typeof heading?.groupingValue === 'string' ? heading.groupingValue : ''
            const isSelected = selection
              ? row.getIsSelected()
              : onRowSelect
                ? selectedRow === row.original
                : undefined
            const selectable = selection ? !selection.disabled : !!onRowSelect
            return (
              <Fragment key={row.id}>
                {heading && (
                  <TableRow data-group={heading.id}>
                    <TableHead
                      scope="rowgroup"
                      colSpan={row.getVisibleCells().length + Number(!!selection)}
                    >
                      <span className="font-semibold">
                        {groupLabel ? asI18n(groupLabel) : m.flow__unspecified()}
                      </span>
                      <span className="ms-2 text-xs tabular-nums text-muted-foreground">
                        {heading.subRows.length}
                      </span>
                    </TableHead>
                  </TableRow>
                )}
                <TableRow
                  striped={striped}
                  data-row-id={row.id}
                  aria-selected={isSelected}
                  data-state={isSelected ? 'selected' : undefined}
                  className={selectable ? 'cursor-pointer' : undefined}
                  onClick={
                    selectable
                      ? (event) => {
                          if (
                            (event.target as Element).closest(
                              'button, a, input, textarea, select, label, [role="button"], [role="checkbox"]',
                            )
                          )
                            return
                          if (selection) row.toggleSelected()
                          else onRowSelect?.(row.original)
                        }
                      : undefined
                  }
                >
                  {selection && (
                    <TableCell>
                      <Checkbox
                        aria-label={selection.label(row.original)}
                        disabled={selection.disabled}
                        checked={row.getIsSelected()}
                        onCheckedChange={(value) => row.toggleSelected(value === true)}
                      />
                    </TableCell>
                  )}
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id} data-column={cell.column.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              </Fragment>
            )
          })}
        </TableBody>
      </Table>
      {!filtered && (
        <p role="status" className="py-2 text-sm text-muted-foreground">
          {m.table__none()}
        </p>
      )}
      {(pages > 1 || page > 1) && (
        <div className="flex items-center justify-end gap-3 text-xs">
          <Button
            size="sm"
            variant="outline"
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
          >
            {m.table__previous()}
          </Button>
          {m.table__page({ page, pages })}
          <Button
            size="sm"
            variant="outline"
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
          >
            {m.table__next()}
          </Button>
        </div>
      )}
    </div>
  )
}
