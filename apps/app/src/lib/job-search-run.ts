import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from './desktop'

const read = () => desktop.post('/search/run/read', {})
type View = Awaited<ReturnType<typeof read>>
export type SearchRun = NonNullable<View['run']>
const key = ['job-search-run']

/**
 * The newest search for jobs. The workflow's run is its only record, so a reload loses nothing. It
 * is read more often while it runs, and now and then for one that the main thread started.
 */
export function useSearchRun() {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: key,
    queryFn: read,
    refetchInterval: ({ state }) => (state.data?.run?.state === 'running' ? 3000 : 20_000),
  })
  const run = query.data?.run
  const news = run && [run.runId, run.added, run.state].join()
  useEffect(() => {
    // Each job is in the tracker as soon as it is added.
    if (news) void client.invalidateQueries({ queryKey: ['tracker'] })
  }, [client, news])
  return run
}

export function useStartSearch() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => desktop.post('/search/run/start', {}),
    onSuccess: ({ run }) => client.setQueryData<View>(key, { run }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key })
      void client.invalidateQueries({ queryKey: ['actions'] })
    },
  })
}

/** Where a search is, or how it ended, in one line. */
export function searchLine(run: SearchRun) {
  const added =
    run.added === 0
      ? m.search__none()
      : run.added === 1
        ? m.search__addedOne()
        : m.search__added({ count: run.added })
  if (run.state === 'running') {
    if (run.waiting) return m.search__waiting()
    const at = run.current ? m.search__at({ place: run.current }) : m.search__starting()
    return run.added ? asI18n([at, added].join(' ')) : at
  }
  const stopped = {
    sign_in: m.search__signIn,
    limit: m.search__limit,
    browser: m.search__browser,
  }
  const problems: string[] = run.stop
    ? [stopped[run.stop]()]
    : run.places.flatMap(({ place, problem }) => (problem ? [`${place}: ${problem}`] : []))
  const interrupted: string[] =
    run.state === 'failed' && !problems.length ? [m.search__failed()] : []
  return asI18n([added, ...problems, ...interrupted].join(' '))
}
