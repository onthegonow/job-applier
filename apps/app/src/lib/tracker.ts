import { createContext, useContext, useLayoutEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { desktop } from './desktop'
const read = () => desktop.post('/editor/tracker', {})
export type TrackerData = Awaited<ReturnType<typeof read>>
export type Job = TrackerData['jobs'][number]
export const isSubmitted = (job: Pick<Job, 'applied' | 'status'>) =>
  !!job.applied || job.status === 'Applied'
/** What the table can be grouped by. The first is the default. */
export const groupings = ['progress', 'company', 'status', 'location', 'source', 'none'] as const
export type Step = Job['completed'][number]
export type RequestItem = Job['requests'][number]
export const DocumentBusy = createContext<(busy: boolean) => void>(() => {})
export function useDocumentBusy(busy: boolean) {
  const report = useContext(DocumentBusy)
  useLayoutEffect(() => {
    report(busy)
    return () => report(false)
  }, [busy, report])
}
export type Change = {
  confirmSubmission?: true
  resumeCriteria?: { text: string; quote: string; group: 'core' | 'preferred' }[]
  jobId: string
  version: number
  patch?: Partial<
    Pick<
      Job,
      | 'notes'
      | 'applied'
      | 'selected'
      | 'status'
      | 'completed'
      | 'message'
      | 'profile'
      | 'lead'
      | 'trackChoice'
    >
  >
  request?: RequestItem['kind']
  formId?: string
  answerIds?: string[]
  finish?: { token: string; result: string; checked?: true }
}
export const trackerKey = ['tracker']
export function useTracker() {
  return useQuery({
    queryKey: trackerKey,
    queryFn: read,
    staleTime: 1500,
    retry: false,
    refetchInterval: (state) =>
      state.state.data?.jobs.some(
        (j) =>
          j.letterPdf === 'pending' ||
          j.downloadState === 'running' ||
          j.downloadState === 'queued',
      )
        ? 2000
        : state.state.data?.activity?.length ||
            state.state.data?.scoring ||
            state.state.data?.jobs.some((j) => j.requests.length || j.letterPdf === 'failed')
          ? 5000
          : false,
  })
}
export function useArchiveJobs() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      jobs: { jobId: string; version: number }[]
      /** Null restores them. */
      reason: NonNullable<Job['archived']>['reason'] | null
    }) => desktop.post('/editor/tracker/archive', input),
    onSettled: () => client.invalidateQueries({ queryKey: trackerKey }),
  })
}

export function useChange() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: Change) => desktop.post('/editor/tracker/change', change),
    onSuccess: (row) =>
      client.setQueryData<TrackerData>(
        trackerKey,
        (prev) =>
          prev && { ...prev, jobs: prev.jobs.map((job) => (job.id === row.id ? row : job)) },
      ),
    onSettled: () => client.invalidateQueries({ queryKey: trackerKey }),
  })
}
export function useJob() {
  const { data } = useTracker()
  const requested = useRouterState({ select: (s) => s.location.search.jobId })
  const preferred = requested ?? localStorage.getItem('letter-job')
  const jobs = data?.jobs ?? []
  const visible = jobs.filter((j) => !j.hiddenFromTracker)
  const job =
    requested === 'main'
      ? undefined
      : ((requested ? jobs : visible).find((j) => j.id === preferred) ??
        visible.find((j) => j.selected && j.downloaded) ??
        visible.find((j) => j.pages && j.downloaded) ??
        visible.find((j) => j.downloaded))
  return { job, id: job?.id ?? '', jobs }
}
export const jobName = (job: Job) => job.company + ' · ' + job.title
