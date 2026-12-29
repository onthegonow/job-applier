import { useQuery, useQueryClient } from '@tanstack/react-query'
import { desktop } from './desktop'

const list = () => desktop.post('/interviews/list', {})
export const readInterview = (interviewId: string) =>
  desktop.post('/interviews/read', { interviewId })
export type Interview = Awaited<ReturnType<typeof list>>['interviews'][number]
export type InterviewDetail = Awaited<ReturnType<typeof readInterview>>
export type Item = InterviewDetail['items'][number]
export type ItemScore = InterviewDetail['review']['scores'][number]
export type Quote = Item['quotes'][number]
export type PartState = Item['parts'][number]['state']

export const readReplies = () => desktop.post('/interviews/replies', {})
export type Replies = Awaited<ReturnType<typeof readReplies>>
export type InterviewReply = Replies['replies'][number]
export const replyKey = ['interview-replies']
/** Prepared replies to interview requests. It comes round while one is being prepared or sent. */
export const useInterviewReplies = () =>
  useQuery({
    queryKey: replyKey,
    queryFn: readReplies,
    refetchInterval: ({ state }) =>
      state.data?.replies.some((each) => each.state === 'proposing' || each.state === 'sending')
        ? 4000
        : 30000,
  })
/** After the person's answer: the replies, and the Needs-you list that counts them. */
export function useRefreshReplies() {
  const client = useQueryClient()
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: replyKey }),
      client.invalidateQueries({ queryKey: ['actions'] }),
    ])
}

export const interviewsKey = ['interviews']
const key = interviewsKey
export const useInterviews = () => useQuery({ queryKey: key, queryFn: list })
export const useInterview = (id: string) =>
  useQuery({
    queryKey: [...key, id],
    queryFn: () => readInterview(id),
    refetchInterval: ({ state }) =>
      state.data?.state === 'reading' || state.data?.review.state === 'scoring' ? 4000 : false,
  })
export function useRefreshInterviews() {
  const client = useQueryClient()
  // Attaching a role can move its status, so the tracker is read again too.
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ['tracker'] }),
    ])
}
/** Takes a deleted interview off the list without asking for it again. */
export function useForgetInterview() {
  const client = useQueryClient()
  return (id: string) =>
    client.setQueryData<Awaited<ReturnType<typeof list>>>(
      key,
      (now) => now && { interviews: now.interviews.filter((each) => each.id !== id) },
    )
}

const types = {
  txt: 'text/plain',
  md: 'text/markdown',
  vtt: 'text/vtt',
  srt: 'application/x-subrip',
} as const
export const transcriptFiles = Object.keys(types)
  .map((extension) => '.' + extension)
  .join(',')

/** Browsers often leave the type of .vtt and .srt files empty, so the name decides. */
export async function importFile(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() as keyof typeof types
  const contentType = types[extension] ?? types.txt
  const upload = await desktop.post('/interviews/upload', { name: file.name, contentType })
  const { fileKey } = await desktop.uploadFile(upload, file, contentType)
  return desktop.post('/interviews/import-file', { fileKey, name: file.name })
}

/** The state of a whole item, from the states of its parts. */
export function overall(parts: { state: PartState }[]): PartState {
  const [first] = parts
  return parts.every((part) => part.state === first.state) ? first.state : 'partial'
}

export function clock(seconds: number) {
  const two = (value: number) => String(Math.floor(value)).padStart(2, '0')
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? minutes + ':' + two(seconds % 60)
    : Math.floor(minutes / 60) + ':' + two(minutes % 60) + ':' + two(seconds % 60)
}
