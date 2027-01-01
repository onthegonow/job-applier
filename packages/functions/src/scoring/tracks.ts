import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, ConflictError, NotFoundError } from '#pikku/error'
import {
  trackLimits,
  type RemoveTrackInput,
  type SaveTrackInput,
  type Standing,
  type Track,
  type TrackAnswer,
} from './tracks.schemas.js'

type Db = Kysely<DB>

export async function readTracks(db: Db): Promise<Track[]> {
  const rows = await db
    .selectFrom('jobApplierTracks')
    .selectAll()
    .where('removedMs', 'is', null)
    .orderBy('createdMs')
    .orderBy('trackId')
    .execute()
  return rows.map(({ trackId, name, goal, rolesJson, industriesJson, updatedMs }) => ({
    ...{ trackId, name, goal },
    roles: JSON.parse(rolesJson) as string[],
    industries: JSON.parse(industriesJson) as string[],
    updatedAt: updatedMs,
  }))
}

const tidy = (items: string[]) => {
  const all = items.map((item) => item.trim()).filter(Boolean)
  return all.filter(
    (item, i) => all.findIndex((each) => each.toLowerCase() === item.toLowerCase()) === i,
  )
}

/** Whether a track of this name fits beside the others. */
function checkRoom(others: Track[], name: string) {
  if (others.length >= trackLimits.tracks)
    throw new BadRequestError(`There can be at most ${trackLimits.tracks} tracks.`)
  if (others.some((each) => each.name.toLowerCase() === name.toLowerCase()))
    throw new BadRequestError(`There is a track “${name}” already.`)
}

/** Adds a track, or changes what is given of one that is there. */
export async function saveTrack(db: Db, input: z.infer<typeof SaveTrackInput>) {
  const { trackId, updatedAt, ...given } = input
  return db.transaction().execute(async (tx) => {
    const tracks = await readTracks(tx)
    const before = tracks.find((each) => each.trackId === trackId)
    if (trackId && !before) throw new NotFoundError('There is no such track.')
    if (before && updatedAt !== undefined && updatedAt !== before.updatedAt)
      throw new ConflictError('The track was changed meanwhile. Read it again, then save.')
    const next = { ...(before ?? { name: '', goal: '', roles: [], industries: [] }), ...given }
    const [name, goal] = [next.name.trim(), next.goal.trim()]
    if (!name || !goal) throw new BadRequestError('A track needs a name and a goal.')
    checkRoom(
      tracks.filter((each) => each !== before),
      name,
    )
    const row = {
      ...{ name, goal },
      rolesJson: JSON.stringify(tidy(next.roles)),
      industriesJson: JSON.stringify(tidy(next.industries)),
      // Two saves in one millisecond still give two versions.
      updatedMs: Math.max(Date.now(), (before?.updatedAt ?? 0) + 1),
    }
    if (before)
      await tx
        .updateTable('jobApplierTracks')
        .set(row)
        .where('trackId', '=', before.trackId)
        .execute()
    else
      await tx
        .insertInto('jobApplierTracks')
        .values({ ...row, trackId: randomUUID(), createdMs: row.updatedMs })
        .execute()
  })
}

/** Removes a track, or brings it back with the jobs the person put in it. */
export async function removeTrack(db: Db, { trackId, undo }: z.infer<typeof RemoveTrackInput>) {
  await db.transaction().execute(async (tx) => {
    const row = await tx
      .selectFrom('jobApplierTracks')
      .select(['name', 'removedMs'])
      .where('trackId', '=', trackId)
      .executeTakeFirstOrThrow(() => new NotFoundError('There is no such track.'))
    if (!row.removedMs !== !!undo) {
      if (undo) checkRoom(await readTracks(tx), row.name)
      await tx
        .updateTable('jobApplierTracks')
        .set({ removedMs: undo ? null : Date.now() })
        .where('trackId', '=', trackId)
        .execute()
    }
  })
}

/** The track of a job: the one the person put it in, or else the one the assistant found. */
export function trackOf(
  tracks: Pick<Track, 'trackId'>[],
  chosen: string | null | undefined,
  found: TrackAnswer | undefined,
): Pick<Standing, 'track' | 'reason' | 'also' | 'chosen'> {
  // A track that was removed since counts as none.
  const known = (id?: string | null) =>
    id && tracks.some(({ trackId }) => trackId === id) ? id : null
  const byPerson = tracks.length > 0 && (chosen === null || !!known(chosen))
  const track = byPerson ? known(chosen) : known(found?.id)
  const also = [known(found?.also), known(found?.id)].find((id) => id && id !== track) ?? null
  return { track, also, chosen: byPerson, reason: (!byPerson && found?.reason) || null }
}

type Compared = { jobId: string; track: string | null; total: number | null; found: string }
/** The place of each job among those of its track. Of equal scores the newer job comes first. */
export function places(jobs: Compared[]) {
  const groups = new Map<string | null, Compared[]>()
  for (const job of jobs)
    if (job.total !== null) groups.set(job.track, [...(groups.get(job.track) ?? []), job])
  return {
    sizeOf: (track: string | null) => groups.get(track)?.length ?? 0,
    placeOf: new Map(
      [...groups.values()].flatMap((group) =>
        group
          .sort((a, b) => b.total! - a.total! || b.found.localeCompare(a.found))
          .map(({ jobId }, i) => [jobId, i + 1] as const),
      ),
    ),
  }
}
