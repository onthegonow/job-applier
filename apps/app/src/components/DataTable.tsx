import { Hint } from './Hint'
import { readPane, writePane } from '@/lib/pane'
import { orderedColumns, readLayout } from '@/lib/table-layout'
import {
  ColumnTools,
  ResizeHandle,
  columnName,
  fitColumns,
  pinOffset,
  useColumnDrag,
} from './ColumnLayout'
import {
  Fragment,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react'
import {
  getCoreRowModel,
  getFilteredRowModel,
  getGroupedRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnDefTemplate,
  type SortingState,
  type VisibilityState,
  type ColumnFiltersState,
} from '@tanstack/react-table'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Columns3,
  ListFilter,
  MoveHorizontal,
  Pin,
  RotateCcw,
} from 'lucide-react'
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
import { cn } from '@project/blocks/lib/utils'
import { m, asI18n } from '@/i18n/messages'

/**
 * What a column shows, in a component of its own that stays the same. `flexRender` mounts the
 * column's own function as the component, and pages write their columns inline: each render then
 * replaced every cell. That lost the focus and a click under way, and WebKit, which lays out the
 * emptied rows in between, lost the scroll position.
 */
function Shown<Context extends object>({
  content,
  context,
}: {
  content: ColumnDefTemplate<Context> | undefined
  context: Context
}) {
  return typeof content === 'function' ? (content(context) as ReactNode) : content
}

function GroupHeading({ name, count, span }: { name: string; count: number; span: number }) {
  return (
    <TableRow data-group={name}>
      <TableHead scope="rowgroup" colSpan={span}>
        <span className="font-semibold">{name ? asI18n(name) : m.flow__unspecified()}</span>
        <span className="ms-2 text-xs tabular-nums text-muted-foreground">{count}</span>
      </TableHead>
    </TableRow>
  )
}

export function DataTable<T>({
  rows,
  columns,
  label,
  initialSorting = [],
  selection,
  groupBy,
  groups,
  firstGroup,
  priorityWithin,
  onRowSelect,
  selectedRow,
  linkedIds,
  getRowId,
  remember,
  hidden = [],
  adjustable = false,
  fillColumn,
  mergeColumn,
  extraFilter,
  controls,
  scroller,
  detail,
  empty,
  striped,
  unpaged = false,
}: {
  adjustable?: boolean
  fillColumn?: string
  /** Rows that follow each other with the same text in this column share one cell for it. */
  mergeColumn?: string
  extraFilter?: { control: ReactNode; active: boolean; reset: () => void }
  /** More controls for the row with the search and the filters. */
  controls?: ReactNode
  /**
   * The rows scroll in this element, below headings that stay, in the height that the parent gives.
   * Without it the page scrolls.
   */
  scroller?: Ref<HTMLDivElement>
  /** Only with `scroller`: about the selected row, below the rows or, with enough room, beside them. */
  detail?: ReactNode
  /** What to say while there are no rows at all. */
  empty?: string
  striped?: boolean
  unpaged?: boolean
  hidden?: string[]
  remember?: string
  rows: T[]
  columns: ColumnDef<T>[]
  label: string
  groupBy?: string
  /** Every group in its order. Each keeps its heading when it is empty, so rows can move into it. */
  groups?: string[]
  firstGroup?: string
  priorityWithin?: { group: string; column: string }
  selection?: {
    label: (row: T) => string
    actions: (selected: T[], clear: () => void) => ReactNode
    disabled?: boolean
  }
  onRowSelect?: (row: T) => void
  linkedIds?: string[]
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
  const container = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (linkedIds?.length)
      container.current?.querySelector('[data-linked]')?.scrollIntoView({ block: 'nearest' })
  }, [linkedIds])
  const layoutKey = adjustable && remember ? 'layout:' + remember : ''
  const selectableRows = !!selection
  const allColumns = useMemo<ColumnDef<T>[]>(
    () =>
      selectableRows
        ? [
            {
              id: 'rowPicker',
              header: m.table__selection(),
              size: 44,
              minSize: 40,
              enableHiding: false,
              enableSorting: false,
              enableColumnFilter: false,
            },
            ...columns,
          ]
        : columns,
    [columns, selectableRows],
  )
  const [layout] = useState(() =>
    readLayout(
      layoutKey ? readPane(layoutKey) : null,
      allColumns.map((c) => c.id ?? ''),
    ),
  )
  const [fillWidth, setFillWidth] = useState(0)
  const sizedColumns = useMemo(
    () =>
      fillColumn && fillWidth
        ? allColumns.map((c) => (c.id === fillColumn ? { ...c, size: fillWidth } : c))
        : allColumns,
    [allColumns, fillColumn, fillWidth],
  )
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
      const sections = [...model.rows].sort(
        (a, b) =>
          (groups
            ? groups.indexOf(String(a.groupingValue)) - groups.indexOf(String(b.groupingValue))
            : 0) ||
          Number(b.groupingValue === firstGroup) - Number(a.groupingValue === firstGroup) ||
          String(a.groupingValue).localeCompare(String(b.groupingValue)),
      )
      // Stable partition after TanStack sorting preserves the active sort in each tier.
      const column = priorityWithin?.column
      const rows = sections.flatMap((group) =>
        column && group.groupingColumnId === priorityWithin?.group
          ? [...group.subRows].sort(
              (a, b) => Number(b.getValue(column)) - Number(a.getValue(column)),
            )
          : group.subRows,
      )
      return { ...model, rows }
    },
    data: rows,
    columns: sizedColumns,
    enableColumnResizing: adjustable,
    columnResizeMode: 'onChange',
    enableColumnPinning: adjustable,
    getRowId,
    initialState: {
      ...layout,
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
    defaultColumn: {
      minSize: 76,
      maxSize: 1200,
      size: 168,
      filterFn: 'includesString',
      sortingFn: 'alphanumeric',
      sortDescFirst: false,
    },
    getColumnCanGlobalFilter: (column) => !!column.accessorFn,
    globalFilterFn: 'includesString',
    autoResetPageIndex: false,
  })
  const current = table.getState(),
    filtered = table.getFilteredRowModel().rows.length
  const {
    sorting,
    columnFilters,
    globalFilter,
    columnOrder,
    columnSizing,
    columnPinning,
    columnSizingInfo,
  } = current
  // Stretch the default only. TanStack keeps explicit user sizes and pin offsets authoritative.
  const fill = fillColumn ? table.getColumn(fillColumn) : undefined
  const otherColumnsWidth =
    fill?.getIsVisible() && columnSizing[fill.id] === undefined
      ? table.getTotalSize() - fill.getSize()
      : null
  useLayoutEffect(() => {
    // Without the scrollbar of the rows.
    const node = container.current?.querySelector('[data-slot="table-container"]')
    if (!node || otherColumnsWidth === null) return
    const resize = () => setFillWidth(Math.max(1, node.clientWidth - otherColumnsWidth))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [otherColumnsWidth])
  const drag = useColumnDrag(table)
  useEffect(() => {
    if (layoutKey && !columnSizingInfo.isResizingColumn)
      writePane(layoutKey, JSON.stringify({ columnOrder, columnSizing, columnPinning }))
  }, [layoutKey, columnOrder, columnSizing, columnPinning, columnSizingInfo.isResizingColumn])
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
  /** The headings of `groups` from one row's group up to, and without, the next row's. */
  const emptyGroups = (after?: string, before?: string) => {
    if (!groups) return null
    const until = before === undefined ? groups.length : groups.indexOf(before)
    return groups
      .slice(after === undefined ? 0 : groups.indexOf(after) + 1, until)
      .map((name) => <GroupHeading key={name} name={name} count={0} span={span} />)
  }
  const span = table.getVisibleLeafColumns().length
  const groupOf = (row?: (typeof model.rows)[number]) =>
    groupBy && row ? String(row.getValue(groupBy)) : undefined
  /** How many rows the shared cell of a row spans. 0 when the cell of an earlier row covers it. */
  const spanOf = (index: number) => {
    if (!mergeColumn) return 1
    const same = (a?: (typeof model.rows)[number], b?: (typeof model.rows)[number]) =>
      !!a && !!b && a.parentId === b.parentId && a.getValue(mergeColumn) === b.getValue(mergeColumn)
    if (same(model.rows[index - 1], model.rows[index])) return 0
    let count = 1
    while (same(model.rows[index], model.rows[index + count])) count++
    return count
  }
  const selected = selection ? table.getFilteredSelectedRowModel().rows : []
  const page = current.pagination.pageIndex + 1
  const pages = unpaged ? 1 : Math.max(1, table.getPageCount())
  return (
    <div
      ref={container}
      className={cn('min-w-0', scroller ? 'flex min-h-0 flex-1 flex-col gap-2' : 'space-y-2')}
    >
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
        <Hint text={m.table__filters()}>
          <Button
            size="sm"
            variant="outline"
            aria-expanded={filters}
            onClick={() => show(!filters)}
          >
            <ListFilter />
            <span>{m.table__filters()}</span>
          </Button>
        </Hint>
        {(filters || extraFilter?.active) && extraFilter?.control}
        <Hint text={m.table__columns()}>
          <Button
            size="sm"
            variant="outline"
            aria-expanded={customize}
            onClick={() => toggle(!customize)}
          >
            <Columns3 />
            <span>{m.table__columns()}</span>
          </Button>
        </Hint>
        {controls}
        {(extraFilter?.active ||
          current.globalFilter ||
          current.columnFilters.length > 0 ||
          current.sorting.length > 0) && (
          <Hint text={m.table__reset()}>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                extraFilter?.reset()
                table.resetSorting(true)
                table.setGlobalFilter('')
                table.resetColumnFilters(true)
                table.firstPage()
              }}
            >
              <RotateCcw />
              <span>{m.table__reset()}</span>
            </Button>
          </Hint>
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
        <span data-table-count className="ms-auto text-xs text-muted-foreground" aria-live="polite">
          {m.table__count({ visible: filtered, total: rows.length })}
        </span>
      </div>
      <div className={scroller ? 'flex min-h-0 min-w-0 flex-1 flex-col gap-2' : 'space-y-2'}>
        {customize && (
          <div
            role="group"
            aria-label={m.table__columns()}
            className="space-y-3 rounded-lg border bg-muted/40 p-3"
          >
            {adjustable && <p className="text-sm text-muted-foreground">{m.table__layoutHelp()}</p>}
            <div
              className={
                adjustable
                  ? 'grid max-h-80 gap-x-6 gap-y-1 overflow-auto xl:grid-cols-2'
                  : 'grid gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5'
              }
            >
              {(adjustable ? orderedColumns(table) : table.getAllLeafColumns()).map((column) => {
                const name = columnName(column)
                return (
                  <div
                    key={column.id}
                    className={
                      adjustable
                        ? 'flex flex-wrap items-center justify-between gap-1 border-b py-1'
                        : 'contents'
                    }
                  >
                    <Label>
                      <Checkbox
                        checked={column.getIsVisible()}
                        disabled={
                          !column.getCanHide() ||
                          (column.getIsVisible() &&
                            table.getVisibleLeafColumns().filter((c) => c.getCanHide()).length ===
                              1)
                        }
                        onCheckedChange={(v) => {
                          if (v !== true) column.setFilterValue(undefined)
                          column.toggleVisibility(v === true)
                          table.firstPage()
                        }}
                      />
                      {asI18n(name)}
                    </Label>
                    {adjustable && <ColumnTools table={table} column={column} />}
                  </div>
                )
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              {adjustable && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => fitColumns(table, container.current)}
                >
                  <MoveHorizontal />
                  {m.table__fit()}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => table.setColumnVisibility({})}>
                {m.table__all()}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  table.resetColumnOrder(true)
                  table.resetColumnSizing(true)
                  table.resetColumnPinning(true)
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
        <div className={scroller ? 'flex min-h-0 flex-1 flex-col @3xl:flex-row' : undefined}>
          <Table
            aria-label={label}
            scroller={scroller}
            adjustable={adjustable}
            style={
              adjustable
                ? ({ '--grid-width': table.getTotalSize() + 'px' } as CSSProperties)
                : undefined
            }
          >
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id}>
                  {group.headers.map((header) => {
                    const column = header.column,
                      sorted = column.getIsSorted()
                    const name = columnName(column)
                    const filter = column.getFilterValue()
                    const heading = (
                      <Shown content={column.columnDef.header} context={header.getContext()} />
                    )
                    const Icon =
                      sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown
                    return (
                      <TableHead
                        key={header.id}
                        {...(adjustable ? drag(column) : {})}
                        data-pinned={column.getIsPinned() || undefined}
                        style={
                          adjustable
                            ? ({
                                '--column-width': column.getSize() + 'px',
                                '--pin-offset': pinOffset(column),
                              } as CSSProperties)
                            : undefined
                        }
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
                        {column.id === 'rowPicker' && selection ? (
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
                        ) : column.getCanSort() ? (
                          <Button
                            variant="ghost"
                            size={adjustable ? 'column' : 'sm'}
                            title={adjustable ? m.table__columnHint({ name }) : undefined}
                            aria-label={m.table__sort({ name })}
                            onClick={(event) => {
                              column.getToggleSortingHandler()?.(event)
                              table.firstPage()
                            }}
                          >
                            {column.getIsPinned() && <Pin className="size-3" />}
                            <span className="truncate">{heading}</span>
                            <Icon className="size-3.5" />
                            {sorted && sorting.length > 1 && (
                              <span className="text-xs">{column.getSortIndex() + 1}</span>
                            )}
                          </Button>
                        ) : (
                          heading
                        )}
                        {adjustable && <ResizeHandle table={table} header={header} />}
                        {filters && column.getCanFilter() && (
                          <Input
                            className={adjustable ? 'mb-2' : 'mb-2 min-w-24'}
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
                const shared = spanOf(index)
                return (
                  <Fragment key={row.id}>
                    {heading && emptyGroups(groupOf(model.rows[index - 1]), groupLabel)}
                    {heading && (
                      <GroupHeading name={groupLabel} count={heading.subRows.length} span={span} />
                    )}
                    <TableRow
                      striped={striped}
                      data-row-id={row.id}
                      data-linked={linkedIds?.includes(row.id) || undefined}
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
                      {row.getVisibleCells().map((cell) => {
                        const merged = cell.column.id === mergeColumn
                        return merged && !shared ? null : (
                          <TableCell
                            key={cell.id}
                            rowSpan={merged && shared > 1 ? shared : undefined}
                            data-column={cell.column.id}
                            data-pinned={cell.column.getIsPinned() || undefined}
                            style={
                              cell.column.getIsPinned()
                                ? ({ '--pin-offset': pinOffset(cell.column) } as CSSProperties)
                                : undefined
                            }
                          >
                            {selection && cell.column.id === 'rowPicker' ? (
                              <Checkbox
                                aria-label={selection.label(row.original)}
                                disabled={selection.disabled}
                                checked={row.getIsSelected()}
                                onCheckedChange={(value) => row.toggleSelected(value === true)}
                              />
                            ) : (
                              <Shown
                                content={cell.column.columnDef.cell}
                                context={cell.getContext()}
                              />
                            )}
                          </TableCell>
                        )
                      })}
                    </TableRow>
                  </Fragment>
                )
              })}
              {emptyGroups(groupOf(model.rows.at(-1)))}
            </TableBody>
          </Table>
          {detail}
        </div>
        {!filtered && (
          <p role="status" className="py-2 text-sm text-muted-foreground">
            {rows.length || !empty ? m.table__none() : empty}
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
    </div>
  )
}
