import { usePaneOpen } from '@/lib/pane'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { DataTable } from '@/components/DataTable'

export function SheetReview({ paneKey }: { paneKey: string }) {
  const [open, expand] = usePaneOpen(paneKey + ':answers', false)
  const [copied, mark] = useState('')
  const facts = useQuery({
    queryKey: ['approved-evidence'],
    queryFn: () => desktop.get('/forms/evidence', undefined),
    enabled: open,
    retry: false,
  })
  const rows = (facts.data?.evidence ?? []).map((item) => ({
    ...item,
    answer: Array.isArray(item.answer) ? item.answer.join(', ') : item.answer,
  }))
  return (
    <>
      <Button size="sm" variant="outline" aria-expanded={open} onClick={() => expand(!open)}>
        {m.job__sheetDisplay()}
      </Button>
      {open && (
        <div className="order-last mt-2 max-h-60 min-w-0 basis-full space-y-3 overflow-auto rounded-lg border bg-background p-4 text-sm">
          <p>{m.job__sheetExplain()}</p>
          {facts.isError ? (
            m.job__failure()
          ) : facts.isPending ? (
            m.job__loading()
          ) : !rows.length ? (
            m.job__noEvidence()
          ) : (
            <DataTable
              label={m.job__sheetDisplay()}
              rows={rows}
              columns={[
                { accessorKey: 'question', header: m.job__question() },
                {
                  accessorKey: 'answer',
                  header: m.job__answer(),
                  cell: ({ row }) => (
                    <>
                      <p>{row.original.answer}</p>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(row.original.answer)
                            .then(() => mark(row.original.answerId))
                            .catch(() => mark(''))
                        }
                      >
                        {copied === row.original.answerId ? m.job__copied() : m.job__copy()}
                      </Button>
                    </>
                  ),
                },
              ]}
            />
          )}
        </div>
      )}
    </>
  )
}
