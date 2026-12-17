import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { Textarea } from '@project/blocks/ui/textarea'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'

export const readSheet = (jobId: string) =>
  desktop.get('/job-applier/requirements/:jobId', { jobId })
const readEvidence = () => desktop.get('/forms/evidence', undefined)
type Display = Awaited<ReturnType<typeof readSheet>> &
  Partial<Awaited<ReturnType<typeof readEvidence>>>
export function useDisplay(jobId: string) {
  return useQuery<Display | null>({
    queryKey: ['codex-display', jobId],
    queryFn: () => null,
    enabled: false,
    staleTime: Infinity,
  }).data
}

// Codex supplies the current review through the open page. No browser storage,
// credential sharing, or second writable copy of the workbook.
export function SheetReview({ jobId, html }: { jobId: string; html?: string }) {
  const client = useQueryClient()
  const [open, expand] = useState(false)
  const [invalid, flag] = useState(false)
  const [input, edit] = useState('')
  const display = useDisplay(jobId)
  const facts = useQuery({
    queryKey: ['approved-evidence'],
    queryFn: readEvidence,
    enabled: open && !display,
    retry: false,
    gcTime: 0,
  })
  const evidence = display?.evidence ?? facts.data?.evidence ?? []
  async function show() {
    try {
      if (!html) throw Error()
      const data: Display = JSON.parse(input)
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html))
      const hash = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join(
        '',
      )
      if (
        data.jobId !== jobId ||
        data.status !== 'ready' ||
        data.sourceHash !== hash ||
        !Array.isArray(data.requirements) ||
        !data.requirements.length ||
        data.requirements.some(
          (row) =>
            !row.id ||
            typeof row.text !== 'string' ||
            typeof row.quote !== 'string' ||
            !row.quote.trim(),
        ) ||
        (data.evidence !== undefined &&
          (!Array.isArray(data.evidence) ||
            data.evidence.some(
              (item) =>
                typeof item.question !== 'string' ||
                !(
                  typeof item.answer === 'string' ||
                  (Array.isArray(item.answer) && item.answer.every((v) => typeof v === 'string'))
                ),
            )))
      )
        throw Error()
      client.setQueryData(['codex-display', jobId], data)
      edit('')
      flag(false)
      expand(false)
    } catch {
      flag(true)
    }
  }
  return (
    <div className="mb-3 text-sm">
      <Button size="sm" variant="outline" aria-expanded={open} onClick={() => expand(!open)}>
        {m.job__sheetDisplay()}
      </Button>
      {open && (
        <div className="mt-2 space-y-3 rounded-lg border bg-background p-4">
          <p>{m.job__sheetExplain({ id: jobId })}</p>
          {evidence.map((item) => (
            <div key={item.answerId} className="space-y-1">
              <strong>{item.question}</strong>
              <p>{Array.isArray(item.answer) ? item.answer.join(', ') : item.answer}</p>
            </div>
          ))}
          <Textarea
            rows={2}
            value={input}
            aria-label={m.job__sheetData()}
            placeholder={m.job__sheetData()}
            onChange={(event) => edit(event.target.value)}
          />
          {invalid && <p role="alert">{m.job__sheetWrong()}</p>}
          <Button size="sm" disabled={!input || !html} onClick={() => void show()}>
            {m.job__sheetRead()}
          </Button>
          {display && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => client.setQueryData(['codex-display', jobId], null)}
            >
              {m.job__sheetClear()}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
