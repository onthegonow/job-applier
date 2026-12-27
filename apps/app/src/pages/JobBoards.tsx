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
  if (!rows.length)
    return (
      <p className="rounded-xl border bg-background p-3 text-sm shadow-sm">
        {m.flow__boardsEmpty()}
      </p>
    )
  // Keep the original sheet indexes for saved column layouts. Source includes the link.
  const fields = [
    [0, m.flow__boardName(), 216],
    [2, m.flow__boardQuality(), 150],
    [3, m.flow__boardType(), 155],
    [4, m.flow__boardFocus(), 183],
    [5, m.flow__boardDescription(), 514],
    [6, m.flow__notes(), 208],
  ] as const
  const columns: ColumnDef<Board>[] = fields.map(([i, header, size]) => ({
    id: 'board' + i,
    header,
    size,
    minSize: 80,
    accessorFn: (row) => row.cells[i],
    cell: ({ row: { original: board } }) => {
      const value = board.cells[i]
      if (i === 0 && board.url) {
        const name = value.trim() || board.url
        return (
          <Button asChild size="cell" variant="link">
            <a
              href={board.url}
              aria-label={m.flow__boardVisit({ name })}
              rel="noreferrer"
              target="_blank"
            >
              {asI18n(name)}
              <ArrowUpRight className="size-3.5" />
            </a>
          </Button>
        )
      }
      return <div className={i === 0 ? 'font-medium' : undefined}>{asI18n(value)}</div>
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
        fillColumn="board6"
        label={m.flow__boards()}
        rows={rows}
        columns={columns}
        getRowId={(row) => row.id}
      />
    </div>
  )
}
