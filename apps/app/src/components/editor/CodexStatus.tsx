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
export function CodexNotice({ status }: { status: ReturnType<typeof useCodexStatus> }) {
  const run = status.data
  const blocked = run?.state === 'blocked'
  const hint = status.isError
    ? m.flow__error()
    : blocked
      ? run.reason === 'workspace'
        ? m.codex__workspace()
        : run.reason === 'tab'
          ? m.codex__tab()
          : run.reason === 'browser' || run.reason === 'permission'
            ? m.codex__browser()
            : run.reason === 'interrupted'
              ? m.codex__interrupted()
              : run.reason === 'connection'
                ? m.codex__connection()
                : run.reason === 'legacy'
                  ? m.flow__queuedHint()
                  : m.codex__review()
      : run?.state === 'running'
        ? m.codex__running()
        : run?.state === 'done'
          ? m.flow__saved()
          : m.flow__waitCodex()
  return (
    <span
      role="status"
      className="inline-flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
    >
      {hint}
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
