import { z } from 'zod'

export const trackLimits = { tracks: 10, name: 60, goal: 1000, list: 10, item: 100 }

const TrackId = z.string().min(1).max(50)
const names = z.array(z.string().max(trackLimits.item)).max(trackLimits.list)
const TrackText = z.object({
  // Pikku writes no type for a schema with an array and the word “In” in one of its texts.
  name: z.string().max(trackLimits.name).describe('A short name, such as “Sales at a clinic”.'),
  goal: z
    .string()
    .max(trackLimits.goal)
    .describe(
      'What the person wants from it, in their own words: why, where, and whether the role, the industry or both lead. Jobs are placed and judged by it.',
    ),
  roles: names.describe('The roles it is about, if they named some. Empty: the goal says it.'),
  industries: names.describe('The industries or kinds of employer, if they named some.'),
})

export const Track = TrackText.extend({
  trackId: TrackId,
  updatedAt: z.number(),
})
export type Track = z.infer<typeof Track>

export const TracksInput = z.object({})
export const Tracks = z.object({
  /** In the order they were added. That is no ranking. */
  tracks: z.array(Track),
  /** Job scores are being brought up to date. */
  scoring: z.boolean(),
})

export const SaveTrackInput = TrackText.partial().extend({
  trackId: TrackId.optional().describe(
    'The track to change, from readTracks. What is left out stays. Without it a new track is added, which needs a `name` and a `goal`.',
  ),
  updatedAt: z
    .number()
    .optional()
    .describe('The `updatedAt` of the track this replaces. Changed meanwhile, nothing is saved.'),
})
export const RemoveTrackInput = z.object({
  trackId: TrackId,
  undo: z.literal(true).optional().describe('Bring the removed track back.'),
})

/** Where the assistant put a job, as it answered. */
export const TrackAnswer = z.object({
  id: z.string().max(50).nullable(),
  reason: z.string().max(400),
  /** Another track whose goal it fits as well. */
  also: z.string().max(50).nullable().optional(),
})
export type TrackAnswer = z.infer<typeof TrackAnswer>

/** Where a job stands among the jobs of its track. */
export const Standing = z.object({
  /** Null: in no track, which the page calls Other. */
  track: z.string().nullable(),
  reason: z.string().nullable(),
  also: z.string().nullable(),
  /** The person put it there. */
  chosen: z.boolean(),
  /** From 1. Null for a job that is not compared: without a score, archived or applied to. */
  place: z.number().nullable(),
  /** How many jobs are compared there. */
  of: z.number(),
})
export type Standing = z.infer<typeof Standing>
