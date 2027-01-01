import { pikkuSessionlessFunc, type SingletonServices } from '#pikku/function'
import { isScoring } from '../../job-applier/job-scores.js'
import { updateTotals } from '../../job-applier/search-priorities.js'
import {
  readTracks as read,
  removeTrack as remove,
  saveTrack as save,
} from '../../scoring/tracks.js'
import {
  RemoveTrackInput,
  SaveTrackInput,
  Tracks,
  TracksInput,
} from '../../scoring/tracks.schemas.js'

const view = async (services: Pick<SingletonServices, 'kysely' | 'workflowRunService'>) => ({
  tracks: await read(services.kysely),
  scoring: await isScoring(services.workflowRunService),
})

export const readTracks = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read the person’s tracks: the separate initiatives of their job search, each with a goal in their own words. Jobs are placed in the track whose goal fits them best and compared only inside it. No track ranks above another, and tracks never change what is searched for. In the job list, `standing` says which track a job is in and why, its place there, and another track it fits. Without tracks all jobs are one list.',
  auth: false,
  readonly: true,
  input: TracksInput,
  output: Tracks,
  func: async ({ kysely, workflowRunService }) => view({ kysely, workflowRunService }),
})

export const saveTrack = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Add a track, or change or rename one. Use it when the person describes an initiative of their job search, such as “I want to go in-house at a clinic, in product or in sales”. Keep `goal` in their own words, also why they want it and whether the role, the industry or both lead. Fill `roles` and `industries` only with what they named. Call readTracks first: to change a track give its `trackId`, and only the fields that change. Every open job is then placed and scored again. Never invent a track, and ask when a goal is unclear. To move one job to another track, use changeJobTracker with `trackChoice`.',
  auth: false,
  input: SaveTrackInput,
  output: Tracks,
  func: async ({ kysely, workflowRunService }, input, { rpc }) => {
    await save(kysely, input)
    await rpc.invoke('scoreAfterChanges')
    return view({ kysely, workflowRunService })
  },
})

export const removeTrack = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Remove a track, only when the person asks for it, or bring it back with `undo`. Its jobs stay and are placed again.',
  auth: false,
  input: RemoveTrackInput,
  output: Tracks,
  func: async ({ kysely, workflowRunService }, input, { rpc }) => {
    await remove(kysely, input)
    // A job that is in no track now counts by the order of the roles again.
    await kysely.transaction().execute((tx) => updateTotals(tx, 'tracks'))
    await rpc.invoke('scoreAfterChanges')
    return view({ kysely, workflowRunService })
  },
})
