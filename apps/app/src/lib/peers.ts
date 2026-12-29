import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { m } from '@/i18n/messages'
import { desktop } from './desktop'
import { pickOf } from '../../../../packages/functions/src/job-applier/peer-study.schemas'

export { pickOf }

const list = () => desktop.post('/peers/list', {})
export const readStudy = (studyId: string) => desktop.post('/peers/read', { studyId })
type Studies = Awaited<ReturnType<typeof list>>
export type Detail = Awaited<ReturnType<typeof readStudy>>
export type Study = Studies['studies'][number]
export type Profile = Detail['profiles'][number]
export type LinkedInSuggestion = Extract<Detail['suggestions'][number], { target: 'linkedin' }>
type Start = Parameters<typeof desktop.post<'/peers/start'>>[1]
export type Started = Awaited<ReturnType<typeof desktop.post<'/peers/start'>>>

const listKey = ['peer-studies']
export const detailKey = (studyId: string) => ['peer-study', studyId]

export const isReading = ({ state }: Study) => state === 'finding' || state === 'reading'
const isBusy = (study: Study) =>
  isReading(study) || study.commentState === 'running' || study.learnState === 'running'

/** Every study, newest first. Read again while one of them is under way. */
export const usePeerStudies = () =>
  useQuery({
    queryKey: listKey,
    queryFn: list,
    refetchInterval: ({ state }) => (state.data?.studies.some(isBusy) ? 5000 : false),
  })

/** Whether the server answered that the study is not there. */
export const isGone = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 404

export const usePeerStudy = (studyId: string | undefined) =>
  useQuery({
    queryKey: detailKey(studyId ?? ''),
    queryFn: () => readStudy(studyId!),
    enabled: !!studyId,
    retry: (failures, error) => !isGone(error) && failures < 3,
    refetchInterval: ({ state }) =>
      !state.data || isGone(state.error)
        ? false
        : // The main chat can add recommendations and record answers, too.
          isBusy(state.data.study)
          ? 3000
          : 5000,
  })

/** The newest study of a role. The server compares roles without case, too. */
export const studyOf = (studies: Study[] | undefined, role: string) =>
  studies?.find((study) => study.role.trim().toLowerCase() === role.trim().toLowerCase())

export function studyLabel(study: Study) {
  const { state, counts } = study
  if (isReading(study)) return m.peers__stateReading()
  if (state === 'needs_person') return m.peers__stateNeeds()
  if (state === 'failed') return m.peers__stateFailed()
  return counts.picked
    ? m.peers__statePicked({ count: counts.picked })
    : m.peers__stateReady({ count: counts.read })
}

/** Shows a study as an action returned it, before the next read. */
function show(client: QueryClient, study: Study) {
  client.setQueryData<Studies>(
    listKey,
    (old) =>
      old && {
        studies: old.studies.some(({ id }) => id === study.id)
          ? old.studies.map((each) => (each.id === study.id ? study : each))
          : [study, ...old.studies],
      },
  )
  client.setQueryData<Detail>(detailKey(study.id), (old) => old && { ...old, study })
}
const settled = (client: QueryClient) => {
  void client.invalidateQueries({ queryKey: listKey })
  // A study waits for the person in the Needs-you list until it has a vote.
  void client.invalidateQueries({ queryKey: ['actions'] })
}

export function useStartStudy() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: Start) => desktop.post('/peers/start', input),
    onSuccess: ({ study }) => {
      show(client, study)
      void client.invalidateQueries({ queryKey: detailKey(study.id) })
    },
    onSettled: () => settled(client),
  })
}

/** Asks the assistant again for what a study is missing: its comments, or the comparison. */
export function useWork(studyId: string, route: '/peers/comment' | '/peers/learn') {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => desktop.post(route, { studyId }),
    onSuccess: (study) => show(client, study),
    onSettled: () => {
      settled(client)
      void client.invalidateQueries({ queryKey: detailKey(studyId) })
    },
  })
}

export function useDeleteStudy(studyId: string, done: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => desktop.post('/peers/delete', { studyId }),
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: listKey })
      client.setQueryData<Studies>(
        listKey,
        (old) => old && { studies: old.studies.filter(({ id }) => id !== studyId) },
      )
      done()
      client.removeQueries({ queryKey: detailKey(studyId) })
    },
    onSettled: () => settled(client),
  })
}

/**
 * The vote or the note on one example, shown at once. Changes to the same example are sent one
 * after the other, and only the last one settles what is shown. The examples keep their places
 * until the study is read again, so nothing moves under the pointer.
 */
export function useVote(studyId: string, url: string) {
  const client = useQueryClient()
  const queryKey = detailKey(studyId)
  const mutationKey = ['peer-vote', studyId, url]
  const patch = (change: Partial<Pick<Profile, 'vote' | 'note'>>) =>
    client.setQueryData<Detail>(
      queryKey,
      (old) =>
        old && {
          ...old,
          profiles: old.profiles.map((each) => (each.url === url ? { ...each, ...change } : each)),
        },
    )
  const isLast = () => client.isMutating({ mutationKey }) === 1
  return useMutation({
    mutationKey,
    scope: { id: mutationKey.join(' ') },
    mutationFn: (change: { vote: Profile['vote']; note?: string }) =>
      desktop.post('/peers/vote', { studyId, url, ...change }),
    onMutate: async (change) => {
      const before = client
        .getQueryData<Detail>(queryKey)
        ?.profiles.find((each) => each.url === url)
      patch(change)
      await client.cancelQueries({ queryKey })
      // A read that ended meanwhile may have put the old vote back.
      patch(change)
      return before && { vote: before.vote, note: before.note }
    },
    onSuccess: async (study, change) => {
      await client.cancelQueries({ queryKey })
      show(client, study)
      if (isLast()) patch(change)
    },
    onError: (_error, _change, before) => {
      if (!isLast()) return
      if (before) patch(before)
      void client.invalidateQueries({ queryKey })
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ['actions'] }),
  })
}
