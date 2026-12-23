import { useQuery } from '@tanstack/react-query'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { Button } from '@project/blocks/ui/button'
import { ExternalLink } from 'lucide-react'

export function useCodexStatus(jobId: string, requestId?: string) {
  return useQuery({
    queryKey: ['codex-status', jobId, requestId],
    enabled: !!requestId,
    queryFn: () => desktop.post('/editor/codex/status', { jobId, requestId: requestId! }),
    refetchInterval: ({ state }) =>
      ['done', 'blocked', 'cancelled'].includes(state.data?.state ?? '') ? false : 2000,
    retry: 1,
  })
}
type Progress = NonNullable<NonNullable<ReturnType<typeof useCodexStatus>['data']>['progress']>
export function FieldStatus({ field }: { field: Progress['fields'][number] }) {
  const issue =
    field.issue &&
    (field.state === 'error' || field.state === 'retrying' || field.state === 'filling')
      ? field.issue
      : null
  return (
    <span
      className={
        issue || field.state === 'error'
          ? 'text-xs font-medium text-destructive'
          : 'text-xs font-medium text-primary'
      }
    >
      {m[`codex__${field.state}`]({ number: field.number })}
      {issue && <> · {m[`codex__issue_${issue}`]()}</>}
    </span>
  )
}

export function CodexNotice({ status }: { status: ReturnType<typeof useCodexStatus> }) {
  const run = status.data
  const blocked = run?.state === 'blocked'
  const progress = run?.progress
  const current = progress?.fields.find((f) => f.state === 'filling' || f.state === 'retrying')
  const hint = status.isError ? (
    m.flow__error()
  ) : blocked ? (
    run.reason === 'incomplete' ? (
      m.codex__incomplete()
    ) : run.reason === 'workspace' ? (
      m.codex__workspace()
    ) : run.reason === 'tab' ? (
      m.codex__tab()
    ) : run.reason === 'browser' || run.reason === 'permission' ? (
      m.codex__browser()
    ) : run.reason === 'interrupted' ? (
      m.codex__interrupted()
    ) : run.reason === 'connection' ? (
      m.codex__connection()
    ) : run.reason === 'legacy' ? (
      m.flow__queuedHint()
    ) : (
      m.codex__review()
    )
  ) : run?.state === 'running' ? (
    progress ? (
      current ? (
        <FieldStatus field={current} />
      ) : progress.fields.length ? (
        m.codex__verifying()
      ) : (
        m.codex__opening()
      )
    ) : (
      m.codex__running()
    )
  ) : run?.state === 'done' ? (
    m.flow__saved()
  ) : (
    m.flow__waitCodex()
  )
  return (
    <span
      role="status"
      className="inline-flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
    >
      {hint}
      {run?.state === 'running' && run.idleSeconds !== undefined && run.idleSeconds >= 30 && (
        <span role="alert" className="font-medium text-destructive">
          {m.codex__stalled({ seconds: run.idleSeconds })}
        </span>
      )}
      {run?.threadId && (
        <Button size="sm" variant="link" asChild>
          <a href={'codex://threads/' + run.threadId}>
            {m.codex__open()}
            <ExternalLink />
          </a>
        </Button>
      )}
    </span>
  )
}
