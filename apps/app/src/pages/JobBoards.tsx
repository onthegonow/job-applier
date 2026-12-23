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
  const labels = [
    m.flow__boardName(),
    m.flow__boardLink(),
    m.flow__boardQuality(),
    m.flow__boardType(),
    m.flow__boardFocus(),
    m.flow__boardDescription(),
    m.flow__notes(),
  ]
  const columns: ColumnDef<Board>[] = labels.map((header, i) => ({
    id: 'board' + i,
    header,
    accessorFn: (row) => (i === 1 ? row.url || row.cells[i] : row.cells[i]),
    cell: ({ row: { original: board } }) => {
      const value = board.cells[i]
      if (i === 1 && board.url)
        return (
          <Button asChild size="cell" variant="link">
            <a
              href={board.url}
              aria-label={m.flow__boardVisit({ name: board.cells[0] })}
              rel="noreferrer"
              target="_blank"
            >
              {m.flow__boardOpen()}
              <ArrowUpRight className="size-3.5" />
            </a>
          </Button>
        )
      if (i === 1 && !value)
        return <span className="text-muted-foreground">{m.flow__boardMissing()}</span>
      return (
        <div
          className={
            i === 5
              ? 'min-w-72 max-w-96 whitespace-normal'
              : i === 0
                ? 'min-w-44 max-w-60 font-medium whitespace-normal'
                : 'min-w-28 max-w-60 whitespace-normal'
          }
        >
          {asI18n(value)}
        </div>
      )
    },
  }))
  return (
    <div className="min-w-0 space-y-3 rounded-xl border bg-background p-3 shadow-sm">
      <p className="text-sm text-muted-foreground">
        {m.flow__boardSummary({ count: rows.length })}
      </p>
      <DataTable
        striped
        unpaged
        remember="job-boards"
        label={m.flow__boards()}
        rows={rows}
        columns={columns}
        getRowId={(row) => row.id}
      />
    </div>
  )
}
