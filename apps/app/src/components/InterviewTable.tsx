import { useMemo } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table'
import { Button } from '@project/blocks/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePanel,
  TableRow,
} from '@project/blocks/ui/table'
import { AnswerScore } from '@/components/InterviewScores'
import { asI18n, m } from '@/i18n/messages'
import { clock, overall, type InterviewDetail, type Item, type Quote } from '@/lib/interviews'

type OpenQuote = (quote: Quote, opener: HTMLElement) => void
const states = {
  answered: m.interview__answered,
  partial: m.interview__partial,
  unanswered: m.interview__unanswered,
  not_captured: m.interview__notCaptured,
}

function Quotes({
  quotes,
  times,
  open,
}: {
  quotes: Quote[]
  times: Map<number, number | null>
  open: OpenQuote
}) {
  return (
    <ul className="space-y-1">
      {quotes.map((quote, index) => {
        const at = times.get(quote.segmentId)
        return (
          <li key={index}>
            <Button
              variant="link"
              size="inline"
              aria-haspopup="dialog"
              onClick={(event) => open(quote, event.currentTarget)}
            >
              {typeof at === 'number'
                ? m.interview__quoteAt({ text: quote.text, time: clock(at) })
                : m.interview__quote({ text: quote.text })}
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

function Answer({ item, children }: { item: Item; children?: React.ReactNode }) {
  const state = overall(item.parts)
  return (
    <div className="space-y-2">
      <p className="font-semibold">{states[state]()}</p>
      {item.parts.length > 1 && (
        <ul className="list-disc space-y-1 ps-5">
          {item.parts.map((part, index) => (
            <li key={index}>
              {m.interview__part({ state: states[part.state](), text: part.text })}
            </li>
          ))}
        </ul>
      )}
      {item.answer ? (
        <p>{asI18n(item.answer.summary)}</p>
      ) : (
        <p className="text-muted-foreground">
          {state === 'unanswered' ? m.interview__noAnswer() : m.interview__noCapture()}
        </p>
      )}
      {children}
    </div>
  )
}

/** What they asked or needed beside what was answered. Below 640 pixels each row stacks. */
export function InterviewTable({
  interview: { items, segments, review },
  type,
  open,
}: {
  interview: InterviewDetail
  type?: Item['type']
  open: OpenQuote
}) {
  const times = useMemo(() => new Map(segments.map(({ id, at }) => [id, at])), [segments])
  const scores = useMemo(
    () => new Map(review.scores.map((score) => [score.itemId, score])),
    [review.scores],
  )
  const columns = useMemo<ColumnDef<Item>[]>(
    () => [
      {
        id: 'type',
        accessorFn: (item) => item.type,
        filterFn: 'equalsString',
        header: m.interview__asked(),
        cell: ({ row: { original: item } }) => (
          <div className="space-y-2">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {item.type === 'question' ? m.interview__question() : m.interview__requirement()}
            </p>
            <p className="font-medium">{asI18n(item.text)}</p>
            <Quotes quotes={item.quotes} times={times} open={open} />
            {item.speakerInferred && (
              <p className="text-xs text-muted-foreground">{m.interview__guessed()}</p>
            )}
          </div>
        ),
      },
      {
        id: 'answer',
        header: m.interview__said(),
        cell: ({ row: { original: item } }) => (
          <Answer item={item}>
            {item.answer && <Quotes quotes={item.answer.quotes} times={times} open={open} />}
            <AnswerScore score={scores.get(item.id)} />
          </Answer>
        ),
      },
    ],
    [times, open, scores],
  )
  const columnFilters = useMemo(() => (type ? [{ id: 'type', value: type }] : []), [type])
  const table = useReactTable({
    data: items,
    columns,
    state: { columnFilters },
    getRowId: (item) => item.id,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  })
  const { rows } = table.getRowModel()
  if (!rows.length) return <p className="py-6 text-sm">{m.interview__none()}</p>
  return (
    <TablePanel flush className="max-sm:*:max-h-none">
      <Table className="table-fixed max-sm:block">
        <TableHeader className="max-sm:sr-only">
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => (
                <TableHead key={header.id} scope="col" className="w-1/2">
                  {flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody className="max-sm:block">
          {rows.map((row) => (
            <TableRow key={row.id} className="max-sm:block">
              {row.getVisibleCells().map((cell) => (
                <TableCell key={cell.id} className="wrap-anywhere max-sm:block">
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TablePanel>
  )
}
