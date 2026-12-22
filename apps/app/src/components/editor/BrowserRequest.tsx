import { useCodexStatus, CodexNotice } from './CodexStatus'
import { useState } from 'react'
import { desktop } from '@/lib/desktop'
import { useMutation } from '@tanstack/react-query'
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
  const reason = status.data?.reason
  const challenge =
    status.data?.state === 'running' && reason?.startsWith('brave:') ? reason.slice(6) : undefined
  const decision = useMutation({
    mutationFn: (allow: boolean) =>
      desktop.post('/editor/codex/brave', {
        jobId: job.id,
        requestId: item.token,
        challenge: challenge!,
        allow,
      }),
    onSuccess: () => status.refetch(),
  })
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
      {challenge ? (
        <>
          <span role="alert">{m.codex__askBrave()}</span>
          <Button size="sm" disabled={decision.isPending} onClick={() => decision.mutate(true)}>
            {m.codex__allowBrave()}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={decision.isPending}
            onClick={() => decision.mutate(false)}
          >
            {m.codex__decline()}
          </Button>
          {decision.isError && <span role="alert">{m.flow__error()}</span>}
        </>
      ) : (
        <CodexNotice status={status} />
      )}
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
          <Button size="sm" variant="outline" asChild>
            <a href={'codex://new?prompt=' + encodeURIComponent(prompt)}>{m.codex__continue()}</a>
          </Button>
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
