import { problem } from '@/lib/preview'
import { Disclosure } from '@/components/Disclosure'
import { Reused } from '@/components/Reused'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient, useIsMutating } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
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
  const decide = useMutation({
    mutationFn: ({ approve, runId }: { approve: boolean; runId: string; version: string }) =>
      desktop.post('/editor/generation/decide', { jobId: id, document, runId, approve }),
    // The status says what became of it, also when the answer was refused.
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['generation', id, document] }),
        client.invalidateQueries({ queryKey: ['tracker'] }),
      ]),
  })
  // A résumé run checks the coverage first, so the list has news when the run goes on to its next step.
  const step = status.data?.status === 'running' ? status.data.step : undefined
  useEffect(() => {
    if (document === 'resume' && runId)
      void client.invalidateQueries({ queryKey: ['assessment', id, region?.toLowerCase()] })
  }, [client, document, id, region, runId, step])
  const result = status.data?.proposal
  const waiting = !!status.data?.waiting && !!result
  const appliedVersion = document === 'letter' ? result?.appliedVersion : undefined
  useEffect(() => {
    if (!appliedVersion) return
    void client.invalidateQueries({
      queryKey: ['assessment', id, document === 'letter' ? 'letter' : region?.toLowerCase()],
    })
    void client.invalidateQueries({ queryKey: ['outline', id] })
  }, [appliedVersion, client, id, document, region])
  // An accepted letter reaches the client before the page has opened it. Here, or in the chat.
  const accepted = decide.variables?.runId === runId && decide.data?.state === 'accepted'
  const replaced = accepted ? decide.variables?.version : result?.version
  const applying = !!appliedVersion && replaced === version && appliedVersion !== version
  const running =
    generate.isPending ||
    decide.isPending ||
    applying ||
    (!!runId && (status.isPending || status.isError || status.data?.status === 'running'))
  return {
    document,
    region,
    generate,
    status,
    result,
    waiting,
    decide,
    runId,
    applying,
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
  onStart,
}: {
  state: State
  existing: boolean
  /** Whether something the person has not settled goes away. */
  asks?: boolean
  disabled: boolean
  /** Makes it the main button of its place, with these words. */
  label?: string
  onStart?: () => void
}) {
  const [confirm, show] = useState(false)
  const { document, running, blocked, generate } = state
  const start = () => {
    show(false)
    onStart?.()
    generate.mutate(existing)
  }
  const letter = document === 'letter'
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
        : letter
          ? existing
            ? m.job__regenerate()
            : m.outline__generate()
          : existing
            ? label
              ? asI18n(label)
              : m.gen__redo()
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
            <span className="block pe-6">{letter ? m.gen__letterTitle() : m.gen__title()}</span>
          </DialogTitle>
          <DialogDescription>
            {letter ? m.gen__letterMessage() : m.gen__message()}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{letter ? m.gen__letterKeep() : m.gen__keep()}</Button>
          </DialogClose>
          <Button disabled={disabled || blocked} onClick={start}>
            {letter ? m.gen__letterReplace() : m.gen__replace()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
type Tagged = { text: string; from: string; adapted?: boolean }
/** The letter in parts. A part with `from` ends with a sentence that was approved for that job, or adapts one. */
function withTags(text: string, tagged: Tagged[]) {
  const parts: { part: string; from?: string; adapted?: boolean }[] = []
  let rest = text
  const inOrder = [...tagged].sort((a, b) => text.indexOf(a.text) - text.indexOf(b.text))
  for (const { text: sentence, from, adapted } of inOrder) {
    const end = rest.indexOf(sentence) + sentence.length
    if (end < sentence.length) continue
    parts.push({ part: rest.slice(0, end), from, adapted })
    rest = rest.slice(end)
  }
  return [...parts, { part: rest }]
}
/** The written letter, with the person's yes or no. Nothing uses it before the yes. */
function LetterProposal({
  state: { decide, runId },
  text,
  tagged,
  version,
}: {
  state: State
  text: string
  tagged: Tagged[]
  version?: string
}) {
  const answer = (approve: boolean) =>
    runId && version !== undefined && decide.mutate({ approve, runId, version })
  return (
    <div className="space-y-3 rounded-md border p-4">
      <div className="whitespace-pre-wrap text-base leading-relaxed">
        {withTags(text, tagged).map(({ part, from, adapted }, i) => (
          <Fragment key={i}>
            {asI18n(part)}
            {from && (
              <span className="ms-1">
                <Reused job={from} adapted={adapted} />
              </span>
            )}
          </Fragment>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={decide.isPending || !version} onClick={() => answer(true)}>
          {m.outline__use()}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={decide.isPending || !version}
          onClick={() => answer(false)}
        >
          {m.outline__decline()}
        </Button>
      </div>
      {decide.isError && decide.variables.runId === runId && (
        <p role="alert">{problem(decide.error, m.outline__decideError())}</p>
      )}
    </div>
  )
}
export function ReviewReport({ state, version }: { state: State; version?: string }) {
  const { status, result, running, generate } = state
  const assistants = useAssistants().data
  if (generate.isError)
    return (
      <p role="alert">
        {problem(
          generate.error,
          assistants && !assistants.active ? m.provider__chooseFirst() : m.gen__error(),
        )}
      </p>
    )
  if (status.isError)
    return (
      <Button variant="outline" onClick={() => void status.refetch()}>
        {m.outline__unavailable()}
      </Button>
    )
  if (running) return null
  if (status.data?.status === 'failed') {
    const { step, problem: code, assistant, resumeAt } = status.data
    return (
      <p role="alert">{workProblem(code, assistant, resumeAt) ?? m.outline__failed({ step })}</p>
    )
  }
  if (!result) return null
  return (
    <div className="space-y-2 text-sm">
      <p role="status">
        {!result.eligible
          ? m.outline__rejected()
          : state.document === 'resume'
            ? m.gen__proposed()
            : !result.appliedVersion
              ? state.waiting
                ? m.outline__waiting()
                : m.outline__stale()
              : result.appliedVersion === version
                ? m.outline__applied()
                : m.gen__changed()}
      </p>
      {state.waiting && result.basedOn && <p>{m.gen__basedOn({ job: result.basedOn })}</p>}
      {state.waiting && (
        <LetterProposal
          state={state}
          text={result.text}
          tagged={[
            ...(result.reused ?? []),
            ...(result.adapted ?? []).map((each) => ({ ...each, adapted: true })),
          ]}
          version={version}
        />
      )}
      <p>
        {m.outline__score({
          matched: result.validation.findings.filter((f) => f.status === 'covered').length,
          total: result.validation.findings.length,
        })}
      </p>
      <Disclosure label={m.outline__critical()}>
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

export function ResumeGeneration({
  plan,
  state,
  version,
  open,
  disabled,
}: Omit<ReturnType<typeof useResumeGeneration>, 'answer'> & {
  /** Whether suggestions wait for a decision. */
  open: boolean
  disabled: boolean
}) {
  const [report, show] = useState(false)
  return (
    <>
      <GenerateButton
        state={state}
        existing={!!plan.data?.runId}
        asks={open}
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
