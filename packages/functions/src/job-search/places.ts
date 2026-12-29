import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { placeKey } from '../job-applier/job-search.js'

const table = 'jobApplierLinkedinPlaces'

/** LinkedIn's number of each place that was looked up, by the place as it was written. */
export async function knownGeoIds(db: Kysely<DB>): Promise<Map<string, string>> {
  const rows = await db.selectFrom(table).select(['place', 'geoId']).execute()
  return new Map(rows.map(({ place, geoId }) => [place, geoId]))
}

export const knownPlace = (db: Kysely<DB>, place: string) =>
  db
    .selectFrom(table)
    .select(['name', 'geoId'])
    .where('place', '=', placeKey(place))
    .executeTakeFirst()

export async function rememberPlace(db: Kysely<DB>, place: string, name: string, geoId: string) {
  const values = { name, geoId, savedMs: Date.now() }
  await db
    .insertInto(table)
    .values({ place: placeKey(place), ...values })
    .onConflict((c) => c.column('place').doUpdateSet(values))
    .execute()
}
