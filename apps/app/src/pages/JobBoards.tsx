import { useQuery } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { DataTable } from '@/components/DataTable'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'

const load = () => desktop.post('/editor/tracker/boards', {})
type Board = Awaited<ReturnType<typeof load>>['boards'][number]
export function JobBoards() {
  const query = useQuery({ queryKey: ['job-boards'], queryFn: load, staleTime: 60000 })
  if (query.isError) return <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
  if (!query.data) return m.job__loading()
  const rows = query.data.boards
  const fields = [
    ['name', m.flow__boardName(), 216],
    ['type', m.flow__boardType(), 155],
    ['focus', m.flow__boardFocus(), 183],
    ['description', m.flow__boardDescription(), 514],
    ['notes', m.flow__notes(), 208],
  ] as const
  const columns: ColumnDef<Board>[] = fields.map(([field, header, size]) => ({
    id: field,
    header,
    size,
    minSize: 80,
    accessorFn: (row) => row[field],
    cell: ({ row: { original: board } }) => {
      if (field === 'name' && board.url)
        return (
          <Button asChild size="cell" variant="link">
            <a
              href={board.url}
              aria-label={m.flow__boardVisit({ name: board.name })}
              rel="noreferrer"
              target="_blank"
            >
              {asI18n(board.name)}
              <ArrowUpRight className="size-3.5" />
            </a>
          </Button>
        )
      const value = board[field]
      return <div className={field === 'name' ? 'font-medium' : undefined}>{asI18n(value)}</div>
    },
  }))
  return (
    <div className="min-w-0 space-y-3 rounded-xl border bg-background p-3 shadow-sm">
      <p className="text-sm text-muted-foreground">
        {m.flow__boardSummary({ count: rows.length })}
      </p>
      <DataTable
        adjustable
        striped
        unpaged
        remember="job-boards"
        fillColumn="notes"
        label={m.flow__boards()}
        rows={rows}
        columns={columns}
        getRowId={(row) => row.id}
      />
    </div>
  )
}
