import { useCodexStatus, CodexNotice } from './CodexStatus'
import { useState } from 'react'
import { Copy, Clock3 } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { asI18n, m } from '@/i18n/messages'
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
export function RequestNotice({ job, item }: { job: Job; item: RequestItem }) {
  const change = useChange()
  const status = useCodexStatus(job.id, item.token)
  const prompt = m.flow__prompt({
    kind: item.kind,
    title: job.title,
    company: job.company,
    id: job.id,
    token: item.token,
  })
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/50 p-3 text-sm">
      <Clock3 className="size-4" />
      <CodexNotice status={status} />
      {status.data?.state === 'blocked' && (
        <>
          {item.kind !== 'fill' && (
            <Button
              size="sm"
              variant="outline"
              disabled={change.isPending}
              onClick={() =>
                change.mutate({ jobId: job.id, version: job.version, request: item.kind })
              }
            >
              {m.job__retry()}
            </Button>
          )}
          <CopyButton text={prompt} label={m.flow__copy()} />
        </>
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
      {change.isError && <span role="alert">{m.flow__error()}</span>}
    </div>
  )
}
