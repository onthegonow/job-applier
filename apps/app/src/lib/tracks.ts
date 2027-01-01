import { useQuery } from '@tanstack/react-query'
import { desktop } from './desktop'

export const tracksKey = ['tracks']
export const readTracks = () => desktop.post('/search/tracks/read', {})
export type Tracks = Awaited<ReturnType<typeof readTracks>>
export type Track = Tracks['tracks'][number]

/** The separate initiatives of the person's job search. */
export const useTracks = () =>
  useQuery({
    queryKey: tracksKey,
    queryFn: readTracks,
    // The person can change them in the main chat, too.
    refetchInterval: 5000,
  })
