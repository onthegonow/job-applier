import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { followEvery, outdated, reloadRequirements } from '@/lib/extraction'
import { postingMissing, whatFailed } from '@/lib/preview'
import { useAssistants, workProblem } from '@/lib/provider'
import type { useRequirements } from './Requirements'

type Text = ReturnType<typeof m.job__loading>
/** Where the reading of a job's requirements is, in words. It needs no job or server to show. */
export type ExtractionState = {
  phase: 'loading' | 'none' | 'working' | 'failed' | 'empty' | 'done' | 'missing' | 'unavailable'
  /** The step that runs now, or why it did not work. */
  detail?: Text | null
  /** Left out where nothing can be started, such as in an application that was sent. */
  action?: { label: Text; run: () => void; pending: boolean }
}

/** Follows the reading, whoever started it, and reloads the page's requirements when it is done. */
export function useExtraction(
  jobId: string,
  { sheet }: Pick<ReturnType<typeof useRequirements>, 'sheet'>,
): ExtractionState {
  const client = useQueryClient()
  const queryKey = ['extraction', jobId]
  const { data: view } = useQuery({
    queryKey,
    enabled: !!jobId,
    retry: false,
    queryFn: () => desktop.post('/editor/requirements/extraction', { jobId }),
    refetchInterval: ({ state }) => followEvery(state.data),
  })
  const old = outdated(view, sheet.data)
  useEffect(() => {
    if (old) void reloadRequirements(client, jobId)
  }, [old, client, jobId])
  const assistants = useAssistants().data
  const start = useMutation({
    mutationFn: () => desktop.post('/editor/requirements/extract', { jobId, again: true }),
    onSuccess: ({ extraction }) => {
      client.setQueryData(queryKey, extraction)
      void client.invalidateQueries({ queryKey: ['tracker'] })
    },
  })
  const extract = (label: Text) => ({
    ...{ label, pending: start.isPending },
    run: () => start.mutate(),
  })
  if (sheet.isError)
    return postingMissing(sheet.error)
      ? { phase: 'missing', detail: m.job__postingMissing() }
      : {
          phase: 'unavailable',
          detail: m.run__requirementsError(),
          action: {
            label: m.job__retry(),
            run: () => void sheet.refetch(),
            pending: sheet.isFetching,
          },
        }
  if (!sheet.data) return { phase: 'loading' }
  const ready = sheet.data.status === 'ready'
  if (ready && sheet.data.prioritized) return { phase: 'done' }
  if (start.isError)
    return {
      phase: 'failed',
      detail: whatFailed(
        start.error,
        assistants && !assistants.active ? m.provider__chooseFirst() : m.req__startError(),
      ),
      action: extract(m.job__retry()),
    }
  switch (view?.state) {
    case 'working':
      return { phase: 'working', detail: m[`req__step_${view.step ?? 'asking'}`]() }
    case 'failed':
      return {
        phase: 'failed',
        detail:
          workProblem(view.code, view.assistant ?? undefined, view.resumeAt ?? undefined) ??
          (view.problem ? asI18n(view.problem) : m.req__startError()),
        action: extract(m.job__retry()),
      }
    case 'done':
      // Some were found a moment ago, and are being loaded.
      return view.count
        ? ready
          ? {
              phase: 'done',
              detail: view.problem
                ? (workProblem(
                    view.code,
                    view.assistant ?? undefined,
                    view.resumeAt ?? undefined,
                  ) ?? asI18n(view.problem))
                : m.req__orderOnly(),
              action: extract(m.req__prioritize()),
            }
          : { phase: 'loading' }
        : { phase: 'empty', detail: m.req__emptyHint(), action: extract(m.req__again()) }
    default:
      if (ready) return { phase: 'done' }
      return { phase: 'none', detail: m.req__noneHint(), action: extract(m.req__extract()) }
  }
}

export const extractionTitle = ({ phase }: ExtractionState) =>
  phase === 'done' ? m.job__unscored() : m[`req__title_${phase}`]()

export function ExtractionNotice({
  state: { phase, detail, action },
  estimated,
}: {
  state: ExtractionState
  /** Below this, the page lists what it took from the posting without reading it. */
  estimated: boolean
}) {
  if ((phase === 'done' && !action) || phase === 'loading') return null
  return (
    <div className="flex flex-wrap items-center gap-2 pb-3 text-sm">
      <p
        role={phase === 'failed' || phase === 'unavailable' ? 'alert' : 'status'}
        className={
          phase === 'failed' ? 'basis-full text-destructive' : 'basis-full text-muted-foreground'
        }
      >
        {phase === 'working' && (
          <LoaderCircle aria-hidden="true" className="me-2 inline size-4 animate-spin" />
        )}
        {detail}
      </p>
      {action && (
        <Button size="sm" disabled={action.pending} onClick={action.run}>
          {action.label}
        </Button>
      )}
      {estimated && <p className="basis-full text-xs text-muted-foreground">{m.req__estimate()}</p>}
    </div>
  )
}
