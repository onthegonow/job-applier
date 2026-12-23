import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient, useIsMutating } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@project/blocks/ui/dialog'
import { m, asI18n } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'

type Region = 'EU' | 'US'
type Plan = { contextHash: string; runId: string | null }
type Document = 'resume' | 'letter'
export function useGeneration(
  id: string,
  region: Region | undefined,
  document: Document,
  version: string | undefined,
  plan: Plan | undefined,
) {
  const client = useQueryClient()
  const rankPending = useIsMutating({ mutationKey: ['rank', id] }) > 0
  const key =
    document === 'resume'
      ? ['outline', id, region, document, version]
      : ['outline', id, region, document]
  const runId = plan?.runId
  const status = useQuery({
    queryKey: ['generation', id, document, region, runId],
    enabled: !!runId,
    queryFn: () =>
      desktop.post('/editor/generation/status', { id, document, region: region!, runId: runId! }),
    refetchInterval: (q) => (q.state.data?.status === 'running' ? 1800 : false),
  })
  const generate = useMutation({
    mutationFn: (replace: boolean) =>
      desktop.post('/editor/generation/start', {
        id,
        region: region!,
        document,
        version: version!,
        contextHash: plan!.contextHash,
        replace,
      }),
    onSuccess: ({ runId }) =>
      client.setQueriesData<Plan>(
        { queryKey: key, exact: document === 'resume' },
        (old) => old && { ...old, runId },
      ),
  })
  const result = status.data?.proposal
  useEffect(() => {
    if (!result?.appliedVersion) return
    void client.invalidateQueries({
      queryKey: ['assessment', id, document === 'letter' ? 'letter' : region?.toLowerCase()],
    })
    void client.invalidateQueries({ queryKey: ['outline', id] })
  }, [result?.appliedVersion, client, id, document, region])
  const running =
    generate.isPending || (!!runId && (status.isPending || status.data?.status === 'running'))
  return {
    document,
    region,
    generate,
    status,
    result,
    running,
    blocked: rankPending || running || !plan || !version,
  }
}
type State = ReturnType<typeof useGeneration>

export function GenerateButton({
  state,
  existing,
  disabled,
  onStart,
}: {
  state: State
  existing: boolean
  disabled: boolean
  onStart?: () => void
}) {
  const [confirm, show] = useState(false)
  const { document, region, running, blocked, generate } = state
  const start = () => {
    show(false)
    onStart?.()
    generate.mutate(existing)
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || blocked}
        onClick={() => (existing ? show(true) : start())}
      >
        <RefreshCw className={running ? 'animate-spin' : undefined} />
        {running
          ? m.gen__busy()
          : document === 'resume'
            ? existing
              ? m.gen__redo()
              : m.gen__resume()
            : existing
              ? m.job__regenerate()
              : m.outline__generate()}
      </Button>
      <Dialog open={confirm} onOpenChange={show}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.gen__title()}</DialogTitle>
            <DialogDescription>{m.gen__message({ region: region ?? '' })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => show(false)}>
              {m.gen__keep()}
            </Button>
            <Button disabled={disabled || blocked} onClick={start}>
              {m.gen__replace()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
export function ReviewReport({ state, version }: { state: State; version?: string }) {
  const { status, result, running, generate } = state
  if (generate.isError) return <p role="alert">{m.gen__error()}</p>
  if (status.isError)
    return (
      <Button variant="outline" onClick={() => void status.refetch()}>
        {m.outline__unavailable()}
      </Button>
    )
  if (running)
    return (
      <p role="status">{status.data?.step ? asI18n(status.data.step) : m.outline__loading()}</p>
    )
  if (status.data?.status === 'failed')
    return <p role="alert">{m.outline__failed({ step: status.data.step })}</p>
  if (!result) return null
  return (
    <div className="space-y-2 text-sm">
      <p role="status">
        {!result.eligible
          ? m.outline__rejected()
          : !result.appliedVersion
            ? m.outline__stale()
            : result.appliedVersion === version
              ? m.outline__applied()
              : m.gen__changed()}
      </p>
      <p>
        {m.outline__score({
          matched: result.validation.findings.filter((f) => f.status === 'covered').length,
          total: result.validation.findings.length,
        })}
      </p>
      <details>
        <summary className="cursor-pointer font-medium">{m.outline__critical()}</summary>
        <dl className="mt-2 space-y-2 text-xs">
          {(Object.keys(result.critique) as (keyof typeof result.critique)[]).map((k) => {
            const finding = result.critique[k]
            return (
              <div key={k}>
                <dt className="font-medium">{m[`outline__${k}`]()}</dt>
                <dd>{asI18n(finding)}</dd>
              </div>
            )
          })}
        </dl>
      </details>
      {!!result.validation.concerns.length && (
        <div>
          <h4 className="font-medium">{m.outline__concerns()}</h4>
          {result.validation.concerns.map((c, i) => (
            <p key={i}>{asI18n(c)}</p>
          ))}
        </div>
      )}
    </div>
  )
}

export function ResumeGeneration({
  id,
  region,
  version,
  disabled,
}: {
  id: string
  region: Region
  version: string
  disabled: boolean
}) {
  const [report, show] = useState(false)
  const plan = useQuery({
    queryKey: ['outline', id, region, 'resume', version],
    queryFn: () => desktop.post('/editor/generation/resume', { id, region }),
    retry: false,
  })
  const state = useGeneration(id, region, 'resume', version, plan.data)
  return (
    <>
      <GenerateButton
        state={state}
        existing={!!plan.data?.branched}
        disabled={disabled || plan.data?.version !== version}
      />
      {plan.isError ? (
        <Button size="sm" variant="ghost" onClick={() => void plan.refetch()}>
          {m.job__retry()}
        </Button>
      ) : (
        (state.status.data || state.generate.isError || state.status.isError) && (
          <Button size="sm" variant="ghost" onClick={() => show(true)}>
            {m.gen__result()}
          </Button>
        )
      )}
      <Dialog open={report} onOpenChange={show}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.gen__result()}</DialogTitle>
            <DialogDescription>{m.outline__critical()}</DialogDescription>
          </DialogHeader>
          <div className="max-h-96 overflow-auto">
            <ReviewReport state={state} version={version} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => show(false)}>
              {m.job__close()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
