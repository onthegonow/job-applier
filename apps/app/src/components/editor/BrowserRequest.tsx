import { problem } from '@/lib/preview'
import { RequestRemarks } from '../AssistantRemarks'
import { type Status, CodexNotice } from './CodexStatus'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { desktop } from '@/lib/desktop'
import { Copy } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { asI18n, m } from '@/i18n/messages'
import { useAutomationRefusal } from '@/lib/provider'
import { useChange, type Job, type RequestItem } from '@/lib/tracker'

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, mark] = useState(false)
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => mark(true),
          () => mark(false),
        )
      }
    >
      <Copy />
      {copied ? m.forms__copied() : asI18n(label)}
    </Button>
  )
}
export function RequestNotice({
  job,
  item,
  status,
}: {
  job: Job
  item: RequestItem
  /** Only the status itself is read, so the activity feed can supply it too. */
  status: Pick<Status, 'data' | 'isError'>
}) {
  const change = useChange()
  const refusal = useAutomationRefusal()
  const [checking, check] = useState(false)
  const client = useQueryClient()
  const goOn = useMutation({
    mutationFn: () => desktop.post('/forms/go-on', { jobId: job.id, requestId: item.token }),
    onSettled: () => client.invalidateQueries({ queryKey: ['actions'] }),
  })
  // A fill that stopped part-way may have entered something. Only the person can say.
  const unknown = item.kind === 'fill' && status.data?.reason === 'interrupted'
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <CodexNotice status={status} />
      <div className="w-full space-y-1 empty:hidden">
        <RequestRemarks requestId={item.token} />
      </div>
      {status.data?.state === 'running' && status.data.waitsFor && (
        <Button size="sm" disabled={goOn.isPending} onClick={() => goOn.mutate()}>
          {m.check__goOn()}
        </Button>
      )}
      {status.data?.state === 'blocked' && unknown && !checking && (
        <Button size="sm" variant="outline" onClick={() => check(true)}>
          {m.forms__checkedPage()}
        </Button>
      )}
      {status.data?.state === 'blocked' && unknown && checking && (
        <Button
          size="sm"
          variant="outline"
          disabled={change.isPending}
          onClick={() =>
            change.mutate({
              jobId: job.id,
              version: job.version,
              finish: { token: item.token, result: m.forms__checkedResult(), checked: true },
            })
          }
        >
          {m.forms__wentIn()}
        </Button>
      )}
      {status.data?.state === 'blocked' && (!unknown || checking) && (
        <Button
          size="sm"
          variant="outline"
          disabled={change.isPending || !!refusal}
          onClick={() =>
            change.mutate({
              jobId: job.id,
              version: job.version,
              request: item.kind,
              formId: item.formId,
              answerIds: item.answerIds,
            })
          }
        >
          {unknown ? m.forms__notIn() : m.job__retry()}
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={change.isPending}
        onClick={() =>
          change.mutate({
            jobId: job.id,
            version: job.version,
            finish: { token: item.token, result: '' },
          })
        }
      >
        {m.flow__cancel()}
      </Button>
      {goOn.isError && <span role="alert">{problem(goOn.error, m.flow__error())}</span>}
      {change.isError && <span role="alert">{problem(change.error, m.flow__error())}</span>}
    </div>
  )
}
