import { queryOptions, useQuery } from '@tanstack/react-query'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { workProblem } from '@/lib/provider'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { ExternalLink } from 'lucide-react'

export function codexStatus(jobId: string, requestId?: string, poll = true) {
  return queryOptions({
    queryKey: ['codex-status', jobId, requestId],
    enabled: !!requestId,
    queryFn: () => desktop.post('/editor/codex/status', { jobId, requestId: requestId! }),
    refetchInterval: ({ state }) =>
      !poll || ['done', 'blocked', 'cancelled'].includes(state.data?.state ?? '') ? false : 2000,
    retry: 1,
  })
}
export function useCodexStatus(jobId: string, requestId?: string, poll = true) {
  return useQuery(codexStatus(jobId, requestId, poll))
}
export type Status = ReturnType<typeof useCodexStatus>
type Progress = NonNullable<NonNullable<Status['data']>['progress']>
export function FieldStatus({
  field,
}: {
  field: Pick<Progress['fields'][number], 'state' | 'number' | 'issue'>
}) {
  if (field.state === 'filled' || field.state === 'existing')
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Checkbox variant="filled" checked disabled aria-hidden="true" />
        {m.forms__filled()}
      </span>
    )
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

export function CodexNotice({ status }: { status: Pick<Status, 'data' | 'isError'> }) {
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
    ) : run.reason === 'closed' ? (
      run.quote ? (
        m.check__closedQuote({ quote: run.quote })
      ) : (
        m.check__closed()
      )
    ) : run.reason === 'recordsChanged' ? (
      m.check__recordsChanged()
    ) : run.reason === 'other' || run.reason === 'needs_user' ? (
      m.check__notDone()
    ) : run.reason === 'tab' ? (
      m.codex__tab()
    ) : run.reason === 'fileAccess' ? (
      m.codex__issue_fileAccess()
    ) : run.reason === 'signIn' || run.reason === 'no_browser' ? (
      m.browser__turnSignIn()
    ) : run.reason === 'browser' || run.reason === 'permission' ? (
      m.codex__browser()
    ) : run.reason === 'missing' ? (
      m.mac__needsAssistant()
    ) : run.reason === 'documentChanged' ? (
      m.action__documentChanged()
    ) : run.reason === 'documentUnapproved' ? (
      m.action__documentUnapproved()
    ) : run.reason === 'humanCheck' ? (
      m.check__late()
    ) : run.reason === 'interrupted' ? (
      m.codex__interrupted()
    ) : run.reason === 'connection' ? (
      m.codex__connection()
    ) : run.reason === 'legacy' ? (
      m.flow__queuedHint()
    ) : (
      (workProblem(run.reason, run.assistant, run.resumeAt) ?? m.codex__review())
    )
  ) : run?.state === 'running' && run.waitsFor ? (
    m[`check__waits_${run.waitsFor}`]()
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
      {run?.state === 'running' && run.movedFor && !run.waitsFor && (
        <span>{m[`check__moved_${run.movedFor}`]()}</span>
      )}
      {hint}
      {run?.state === 'running' && run.idleSeconds !== undefined && run.idleSeconds >= 30 && (
        <span role="alert" className="font-medium text-destructive">
          {m.codex__stalled({ seconds: run.idleSeconds })}
        </span>
      )}
      {run?.threadId && <ThreadLink id={run.threadId} />}
    </span>
  )
}

export function ThreadLink({ id }: { id: string }) {
  return (
    <Button size="sm" variant="link" asChild>
      <a href={'codex://threads/' + id}>
        {m.codex__open()}
        <ExternalLink />
      </a>
    </Button>
  )
}
