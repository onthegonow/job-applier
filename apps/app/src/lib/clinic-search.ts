import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from './desktop'
import { kindLabels, prospectsKey } from './health'

const read = () => desktop.post('/health-outreach/search/read', {})
type View = Awaited<ReturnType<typeof read>>
export type ClinicSearch = NonNullable<View['run']>
type Start = Parameters<typeof desktop.post<'/health-outreach/search/start'>>[1]
const key = ['clinic-search']

/**
 * The newest search for clinics. The workflow's run is its only record, so a reload loses nothing.
 * It is read more often while it runs, and now and then for one that the main chat started.
 */
export function useClinicSearch() {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: key,
    queryFn: read,
    refetchInterval: ({ state }) => (state.data?.run?.state === 'running' ? 3000 : 20_000),
  })
  const run = query.data?.run
  const news = run && [run.runId, run.added.length, run.state].join()
  useEffect(() => {
    // Each clinic is in the list as soon as it is saved.
    if (news) void client.invalidateQueries({ queryKey: prospectsKey })
  }, [client, news])
  return query
}

export function useFindClinics() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (wanted: Start) => desktop.post('/health-outreach/search/start', wanted),
    onSuccess: ({ run }) => client.setQueryData<View>(key, { run }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

/** Where a search is, or how it ended, as the sentences of one line. */
export function clinicSearchLines(run: ClinicSearch) {
  const homeopathic = run.added.filter(({ homeopathy }) => homeopathy === 'found').length
  const proposed = run.added.length - homeopathic
  const glp1 = run.added.filter((each) => each.glp1 === 'yes' && each.homeopathy !== 'found').length
  const added = [
    proposed === 0
      ? m.health__find_none()
      : proposed === 1
        ? m.health__find_addedOne({ glp1 })
        : m.health__find_added({ count: proposed, glp1 }),
    ...(homeopathic ? [m.health__find_homeopathic({ count: homeopathic })] : []),
  ]
  const linkedin = {
    sign_in: m.health__find_linkedinSignIn,
    limit: m.health__find_linkedinLimit,
    assistant: m.health__find_linkedinFailed,
  }
  const notes = run.linkedin ? [linkedin[run.linkedin]()] : []
  if (run.state === 'running') {
    if (run.waiting) return [m.health__find_waiting()]
    const { checked, toCheck: total, current } = run
    if (!total || !current) return [m.health__find_looking({ city: run.city })]
    const at = Math.min(checked + 1, total)
    const now = m.health__find_checking({ name: current, at, total })
    return [now, ...(run.added.length ? added : []), ...notes]
  }
  const skipped = run.skipped.length ? [m.health__find_skipped({ count: run.skipped.length })] : []
  const kinds = run.unread.map((kind) => String(kindLabels[kind]())).join(', ')
  const unread = kinds && !run.stop ? [m.health__find_unread({ kinds: asI18n(kinds) })] : []
  const stops = { browser: m.health__find_browser, assistant: m.health__find_assistant }
  const end = run.stop
    ? [stops[run.stop]()]
    : run.state === 'failed'
      ? [m.health__find_failed()]
      : []
  return [
    m.health__find_ended({ city: run.city }),
    ...added,
    ...skipped,
    ...unread,
    ...notes,
    ...end,
  ]
}
