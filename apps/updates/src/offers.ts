import type { Kysely } from 'kysely'
import type { DB } from '#updates-db/schema.gen.js'
import type { Channel } from '../../../release/layout.ts'

export const BUCKET = 'releases'
/** How long a download link works. An open app asks again every six hours while it is awake. */
export const LINK_SECONDS = 7 * 24 * 60 * 60

/** Where a version's files are kept. The server chooses the key, never the caller. */
export const fileKey = (version: string, file: 'archive' | 'image') =>
  file === 'archive' ? `${version}/app.tar.gz` : `${version}/Job-Applier-${version}.dmg`

/** What every copy is offered. Anyone may ask: a release is public once it is here. */
export const OPEN: Channel = 'early'

type Database = Pick<Kysely<DB>, 'selectFrom'>

/** The version a channel offers now. */
export async function offered(kysely: Database, channel: Channel) {
  const pointer = await kysely
    .selectFrom('channel')
    .select('version')
    .where('name', '=', channel)
    .executeTakeFirst()
  return pointer?.version ?? null
}

/** Whether any channel offers this version. Its files and details are then fixed. */
export async function isOffered(kysely: Database, version: string) {
  const pointer = await kysely
    .selectFrom('channel')
    .select('name')
    .where('version', '=', version)
    .executeTakeFirst()
  return Boolean(pointer)
}
