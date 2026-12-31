// The portraits of the people in step 4. The app takes them itself from pages that a search has
// open in its own browser. The files are in the content store, with the key on the lead.
import { Readable } from 'node:stream'
import type { ContentService } from '@pikku/core/services'
import type { BackgroundBrowser, Leave, Portrait } from '../services/background-browser.js'
import { linkedInProfile } from './outreach-search.js'
import type { SearchResult } from './outreach-search.js'
import { browserRun, queue, type Board, type Lead, type Store } from './outreach.js'
import { digest, localIntakeUrl } from './storage.js'

const bucket = 'files'
const folder = 'outreach-photos/'
/** Well above a portrait of 800 pixels, the largest that LinkedIn shows. */
const mostBytes = 2_000_000
const linkLastsSeconds = 60 * 60

/** Photos are taken only for a search for people, never for a send or the regular check. */
export async function searchesPeople(db: Store, runId: string) {
  const board = await db
    .selectFrom('jobApplierOutreachBoards')
    .select('jobId')
    .where('searchRun', '=', runId)
    .where('search', '=', 'find')
    .executeTakeFirst()
  return !!board
}

/** The kind of picture its own first bytes name, whatever the site called it. */
function kindOf(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg'
  if (bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'webp'
  // Its first box lists the formats a reader may use.
  if (bytes.toString('latin1', 4, 8) === 'ftyp') {
    const brands = bytes.toString('latin1', 8, Math.min(bytes.readUInt32BE(0), 64))
    if (/^(?:.{4})*avi[fs]/s.test(brands)) return 'avif'
  }
  return null
}
/** The name holds no person's name, because storage logs its keys. */
const keyOf = (runId: string, id: string) => `${folder}${runId}/${digest(id)}.`

/** Keeps the first photo of each person until the search is saved, and says what became of each. */
async function keep(content: ContentService, runId: string, found: Portrait[]) {
  const ends: string[] = []
  if (!found.length) return ends
  const had = await content.listFilesByPrefix(bucket, `${folder}${runId}/`)
  for (const { profile, bytes } of found) {
    const id = linkedInProfile.safeParse(profile).data
    const kind = bytes && kindOf(bytes)
    const key = id && keyOf(runId, id)
    if (!key) ends.push('without a usable profile address')
    else if (!bytes) ends.push('without bytes')
    else if (!kind) ends.push(`of an unknown kind (${bytes.toString('hex', 0, 12)})`)
    else if (bytes.length > mostBytes)
      ends.push(`too large (${Math.round(bytes.length / 1000)} kB)`)
    else if (had.some((each) => each.startsWith(key))) ends.push('there already')
    else {
      await content.writeFile({ bucket, key: key + kind, stream: Readable.from([bytes]) })
      had.push(key + kind)
      ends.push('saved')
    }
  }
  return ends
}
/** The same words once, with how often: "2 saved, 1 without bytes". */
const counted = (words: string[]) =>
  [...new Set(words)]
    .map((word) => `${words.filter((each) => each === word).length} ${word}`)
    .join(', ')

type Log = { info: (message: string) => void; warn: (message: string) => void }

/**
 * Takes the portraits that the open page shows. A photo is never worth a failed search. The log
 * says how each page was judged, because LinkedIn changes its pages without notice.
 */
export async function takePhotos(
  content: ContentService,
  browser: BackgroundBrowser,
  leave: Leave,
  runId: string,
  logger?: Log,
) {
  try {
    const { found, note } = await browser.portraits(leave)
    const line = [note, counted(await keep(content, runId, found))].filter(Boolean).join('; ')
    if (browser.notes(leave, line)) logger?.info('Outreach photos, ' + line)
  } catch (error) {
    // The page moved on, or the browser let go of the picture. The initials stay.
    const reason = error instanceof Error ? error.message : ''
    // Only a short plain reason: a longer one could name a person or a page.
    const plain = /^[\w .,'-]{1,80}$/.test(reason) ? reason : 'an error'
    logger?.warn('Outreach photos could not be read: ' + plain)
  }
}

/** The photos of one search by person, with those an assistant exported from its own browser. */
export async function photosFrom(content: ContentService, runId: string, { leads }: SearchResult) {
  const exported = leads
    .flatMap((lead) => [lead, ...(lead.mutualProfiles ?? [])])
    .flatMap(({ id, photo }) =>
      photo ? [{ profile: id, bytes: Buffer.from(photo.split(',')[1], 'base64') }] : [],
    )
  await keep(content, runId, exported)
  const keys = await content.listFilesByPrefix(bucket, `${folder}${runId}/`)
  return {
    photoOf: (id: string) => keys.find((key) => key.startsWith(keyOf(runId, id))),
    /** What became of the photos, for the log. One can be of a page that no lead came from. */
    outcome({ leads }: Board) {
      const contacts = leads.flatMap((lead) => lead.mutualProfiles ?? [])
      const used = new Set([...leads, ...contacts].map(({ photo }) => photo))
      const without = (people: { photo?: string }[]) =>
        `${people.filter(({ photo }) => photo === undefined).length} of ${people.length}`
      return (
        `search saved: ${keys.length} photos, ${keys.filter((key) => !used.has(key)).length} not used; ` +
        `without a photo: ${without(leads)} leads, ${without(contacts)} shared contacts`
      )
    },
  }
}

/** Gives a photo to everybody on a board who has none, except where the person removed it. */
export async function addPhotos(db: Store, b: Board, photoOf: (id: string) => string | undefined) {
  const rows = await db
    .selectFrom('jobApplierOutreachLeads')
    .select('profile')
    .where('photo', '=', '')
    .execute()
  const removed = new Set(rows.map(({ profile }) => profile))
  const wanted = (id: string) => (removed.has(id) || id === b.account ? undefined : photoOf(id))
  for (const lead of b.leads) {
    lead.photo = removed.has(lead.id) ? '' : (lead.photo ?? wanted(lead.id))
    lead.mutualProfiles = lead.mutualProfiles?.map((person) => ({
      ...person,
      photo: removed.has(person.id) ? undefined : (person.photo ?? wanted(person.id)),
    }))
  }
}

/**
 * Deletes the files that no lead uses, but not those of work that is still under way. What fails
 * stays for the next time: tidying up never decides how a send or a search ended.
 */
export async function sweepPhotos({
  content,
  kysely: db,
  logger,
}: {
  content: ContentService
  kysely: Store
  logger: Pick<Log, 'warn'>
}) {
  try {
    // In this order, so that a photo taken or saved meanwhile is never one of those deleted.
    const keys = await content.listFilesByPrefix(bucket, folder)
    if (!keys.length) return
    const run = await browserRun(db)
    const { boards } = await queue(db)
    const all = Object.values(boards)
    const used = new Set(
      all.flatMap(({ leads }) =>
        leads.flatMap((l) => [l.photo, ...(l.mutualProfiles ?? []).map(({ photo }) => photo)]),
      ),
    )
    const live = [run, ...all.map((b) => b.searchRun)].flatMap((id) =>
      id ? `${folder}${id}/` : [],
    )
    for (const key of keys)
      if (!used.has(key) && !live.some((each) => key.startsWith(each)))
        await content.deleteFile({ bucket, key })
  } catch (error) {
    logger.warn('Unused outreach photos were not deleted: ' + String(error))
  }
}

/** The leads as a page shows them: a link that expires in place of each key. */
export async function withPhotoLinks(content: ContentService, leads: Lead[]): Promise<Lead[]> {
  const link = async (key?: string) => {
    if (!key?.startsWith(folder)) return key
    const url = await content.getDownloadURL({ bucket, key, expiresInSeconds: linkLastsSeconds })
    return url.startsWith('/') ? localIntakeUrl('/api' + url) : url
  }
  return Promise.all(
    leads.map(async (l) => ({
      ...l,
      photo: await link(l.photo),
      mutualProfiles:
        l.mutualProfiles &&
        (await Promise.all(
          l.mutualProfiles.map(async (person) => ({ ...person, photo: await link(person.photo) })),
        )),
    })),
  )
}
