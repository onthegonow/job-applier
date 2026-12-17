import { useState } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpDown, ListFilter } from 'lucide-react'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@project/blocks/ui/table'
import { Input } from '@project/blocks/ui/input'
import { Button } from '@project/blocks/ui/button'
import { m, asI18n } from '@/i18n/messages'

export function DataTable<T>({
  rows,
  columns,
  label,
  initialSorting = [],
  getRowId,
}: {
  rows: T[]
  columns: ColumnDef<T>[]
  label: string
  initialSorting?: SortingState
  getRowId?: (row: T, index: number) => string
}) {
  const [filters, show] = useState(false)
  const table = useReactTable({
    data: rows,
    columns,
    getRowId,
    initialState: { sorting: initialSorting, pagination: { pageIndex: 0, pageSize: 20 } },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    defaultColumn: { filterFn: 'includesString', sortingFn: 'alphanumeric', sortDescFirst: false },
    getColumnCanGlobalFilter: (column) => !!column.accessorFn,
    globalFilterFn: 'includesString',
    autoResetPageIndex: false,
  })
  const current = table.getState(),
    filtered = table.getFilteredRowModel().rows.length
  const page = current.pagination.pageIndex + 1
  const pages = Math.max(1, table.getPageCount())
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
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
        <Button size="sm" variant="outline" aria-expanded={filters} onClick={() => show(!filters)}>
          <ListFilter />
          {m.table__filters()}
        </Button>
        {(current.globalFilter ||
          current.columnFilters.length > 0 ||
          current.sorting.length > 0) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              table.resetSorting(true)
              table.resetGlobalFilter()
              table.resetColumnFilters()
              table.firstPage()
            }}
          >
            {m.table__reset()}
          </Button>
        )}
        <span className="ms-auto text-xs text-muted-foreground" aria-live="polite">
          {m.table__count({ visible: filtered, total: rows.length })}
        </span>
      </div>
      <Table aria-label={label}>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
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
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <TableCell key={cell.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))}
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
