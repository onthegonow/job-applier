import { problem } from '@/lib/preview'
import { Disclosure } from '@/components/Disclosure'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient, useIsMutating } from '@tanstack/react-query'
import { ClipboardCheck, RefreshCw } from 'lucide-react'
import { Hint } from '../Hint'
import { Button } from '@project/blocks/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogClose,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@project/blocks/ui/dialog'
import { m, asI18n } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useAssistants, workProblem } from '@/lib/provider'

type Region = 'EU' | 'US'
type Plan = { contextHash: string; runId: string | null }
type Document = 'resume' | 'letter'
export function useGeneration(
  id: string,
  region: Region | undefined,
  document: Document,
  version: string | undefined,
  query: { data: Plan | undefined; isPending: boolean },
  /** Saves what is still open, and gives the plan as it is then. */
  settle?: () => Promise<Plan>,
) {
  const client = useQueryClient()
  const rankPending = useIsMutating({ mutationKey: ['rank', id] }) > 0
  const key =
    document === 'resume'
      ? ['outline', id, region, document, version]
      : ['outline', id, region, document]
  const plan = query.data
  const runId = plan?.runId
  const status = useQuery({
    queryKey: ['generation', id, document, region, runId],
    enabled: !!runId,
    queryFn: () =>
      desktop.post('/editor/generation/status', { id, document, region: region!, runId: runId! }),
    refetchInterval: (q) =>
      q.state.status === 'error' || q.state.data?.status === 'running' ? 1800 : false,
  })
  const generate = useMutation({
    mutationFn: async (replace: boolean) => {
      const { contextHash } = settle ? await settle() : plan!
      return desktop.post('/editor/generation/start', {
        id,
        region: region!,
        document,
        version: version!,
        contextHash,
        replace,
      })
    },
    onSuccess: ({ runId }) => {
      void client.invalidateQueries({ queryKey: ['tracker'] })
      // The job's first résumé can start from a branch, which gives it a copy of its own.
      if (document === 'resume') void client.invalidateQueries({ queryKey: ['plate-resume'] })
      client.setQueriesData<Plan>(
        { queryKey: key, exact: document === 'resume' },
        (old) => old && { ...old, runId },
      )
    },
  })
  // A résumé run checks the coverage first, so the list has news when the run goes on to its next step.
  const step = status.data?.status === 'running' ? status.data.step : undefined
  useEffect(() => {
    if (document === 'resume' && runId)
      void client.invalidateQueries({ queryKey: ['assessment', id, region?.toLowerCase()] })
  }, [client, document, id, region, runId, step])
  const result = status.data?.proposal
  const running =
    generate.isPending ||
    (!!runId && (status.isPending || status.isError || status.data?.status === 'running'))
  return {
    document,
    region,
    generate,
    status,
    result,
    // After restarts cut a run off for good, another one goes on with its work.
    runId: status.data?.runId ?? runId,
    step,
    locked: running || (!!id && !!version && query.isPending),
    running,
    blocked: rankPending || running || !plan || !version,
  }
}
type State = ReturnType<typeof useGeneration>

export function GenerateButton({
  state,
  existing,
  asks = existing,
  disabled,
  label,
}: {
  state: State
  existing: boolean
  /** Whether something the person has not settled goes away. */
  asks?: boolean
  disabled: boolean
  /** Makes it the main button of its place, with these words. */
  label?: ReturnType<typeof asI18n>
}) {
  const [confirm, show] = useState(false)
  const { document, running, blocked, generate } = state
  const start = () => {
    show(false)
    generate.mutate(asks)
  }
  const trigger = (
    <Button
      variant={label ? 'default' : 'outline'}
      size="sm"
      disabled={disabled || blocked}
      onClick={asks ? undefined : start}
    >
      <RefreshCw className={running ? 'animate-spin' : undefined} />
      {running
        ? m.gen__busy()
        : existing
          ? (label ?? m.gen__redo())
          : document === 'letter'
            ? m.outline__generate()
            : m.gen__resume()}
    </Button>
  )
  if (!asks) return trigger
  return (
    <Dialog open={confirm} onOpenChange={show}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={m.job__close()}>
        <DialogHeader>
          <DialogTitle>
            <span className="block pe-6">{m.gen__title()}</span>
          </DialogTitle>
          <DialogDescription>{m.gen__message()}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{m.gen__keep()}</Button>
          </DialogClose>
          <Button disabled={disabled || blocked} onClick={start}>
            {m.gen__replace()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
/** Why the last run left nothing to use, or null. */
export function useProblem(state?: State) {
  const assistants = useAssistants().data
  if (!state) return null
  const { generate, running, status } = state
  if (generate.isError)
    return problem(
      generate.error,
      assistants && !assistants.active ? m.provider__chooseFirst() : m.gen__error(),
    )
  if (running) return null
  if (status.data?.status === 'failed') {
    const { step, problem: code, assistant, resumeAt } = status.data
    return workProblem(code, assistant, resumeAt) ?? m.outline__failed({ step })
  }
  return status.data?.proposal?.eligible === false ? m.outline__rejected() : null
}
function ReviewReport({ state }: { state: State }) {
  const { status, result, running } = state
  const failed = useProblem(state)
  if (status.isError)
    return (
      <Button variant="outline" onClick={() => void status.refetch()}>
        {m.outline__unavailable()}
      </Button>
    )
  if (running) return null
  if (!result) return failed && <p role="alert">{failed}</p>
  return (
    <div className="space-y-2 text-sm">
      <p role="status">
        {failed ?? (state.document === 'letter' ? m.gen__letterPlaced() : m.gen__proposed())}
      </p>
      {result.basedOn && <p>{m.gen__basedOn({ job: result.basedOn })}</p>}
      <p>
        {m.outline__score({
          matched: result.validation.findings.filter((f) => f.status === 'covered').length,
          total: result.validation.findings.length,
        })}
      </p>
      <Disclosure view="generation:critical" label={m.outline__critical()}>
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
      </Disclosure>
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

type Answer = {
  runId: string
  question: string
  kind: 'fact' | 'no' | 'clear'
  text?: string
}
export function useResumeGeneration(id: string, region: Region, version: string) {
  const plan = useQuery({
    queryKey: ['outline', id, region, 'resume', version],
    queryFn: () => desktop.post('/editor/generation/resume', { id, region }),
    enabled: !!id && !!version,
    placeholderData: (last) => (last?.id === id && last.region === region ? last : undefined),
    retry: false,
  })
  const client = useQueryClient()
  const lastAnswer = useRef<Promise<unknown>>(undefined)
  const state = useGeneration(id, region, 'resume', version, plan, async () => {
    // An answer that is still being saved, here or in the chat, belongs to what is written next.
    await lastAnswer.current
    const { data } = await plan.refetch({ throwOnError: true })
    return data!
  })
  const saveAnswer = useMutation({
    scope: { id: 'answers-' + id },
    mutationFn: (input: Answer) =>
      desktop.post('/editor/generation/answer', { jobId: id, ...input }),
    onSuccess: ({ answers }) => {
      client.setQueriesData<{ answers?: typeof answers }>(
        { queryKey: ['generation', id, 'resume'] },
        (old) => old && { ...old, answers },
      )
      void client.invalidateQueries({ queryKey: ['outline', id] })
    },
  })
  const answer = (input: Answer) => {
    const saving = saveAnswer.mutateAsync(input)
    lastAnswer.current = saving
    return saving
  }
  return { plan, state, version, answer }
}

export type Generation = {
  plan: { isError: boolean; refetch: () => unknown }
  state: State
}
/** Starts a document's next version and says how the last one was judged. */
export function GenerationControls({
  plan,
  state,
  open,
  disabled,
}: Generation & {
  /** Whether suggestions wait for a decision. */
  open: boolean
  disabled: boolean
}) {
  const [report, show] = useState(false)
  return (
    <>
      <GenerateButton state={state} existing={!!state.runId} asks={open} disabled={disabled} />
      {plan.isError ? (
        <Button size="sm" variant="ghost" onClick={() => void plan.refetch()}>
          {m.job__retry()}
        </Button>
      ) : (
        (state.status.data || state.generate.isError || state.status.isError) && (
          <Hint text={m.gen__result()}>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={m.gen__result()}
              onClick={() => show(true)}
            >
              <ClipboardCheck />
            </Button>
          </Hint>
        )
      )}
      <Dialog open={report} onOpenChange={show}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.gen__result()}</DialogTitle>
            <DialogDescription>{m.outline__critical()}</DialogDescription>
          </DialogHeader>
          <div className="max-h-96 overflow-auto">
            <ReviewReport state={state} />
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
