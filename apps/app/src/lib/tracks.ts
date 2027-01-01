import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { desktop } from './desktop'
import { readPane, writePane } from './pane'
import type { Job, TrackerData } from './tracker'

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

const all = 'all'
const other = 'other'

/** The jobs of each tab: all of them, those of each track, and those in no track. */
export function byTrack<J extends Pick<Job, 'standing'>>(tracks: TrackerData['tracks'], jobs: J[]) {
  const within = (id: string) => jobs.filter(({ standing }) => standing.track === id)
  return [
    { id: all, name: null, jobs },
    ...tracks.map(({ trackId, name }) => ({ id: trackId, name, jobs: within(trackId) })),
    {
      ...{ id: other, name: null },
      // A job that was not read yet has no reason to be in none of them.
      jobs: jobs.filter(({ standing: { track, chosen, reason } }) => !track && (chosen || reason)),
    },
  ]
}

/** The chosen tab. Without its track, or without any track, it is the one with all jobs. */
export const tabOf = (tracks: TrackerData['tracks'], saved: string | null) =>
  tracks.length && saved && (saved === other || tracks.some(({ trackId }) => trackId === saved))
    ? saved
    : all

export function useTrackTab(tracks: TrackerData['tracks']) {
  const [saved, set] = useState(() => readPane('tracker-track'))
  const choose = (id: string) => {
    set(id)
    writePane('tracker-track', id)
  }
  return [tabOf(tracks, saved), choose] as const
}
