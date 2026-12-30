import type { Kysely, Selectable } from 'kysely'
import type { z } from 'zod'
import type { DB, JobApplierHealthProspects } from '#job-db/schema.gen.js'
import { ConflictError, NotFoundError } from '#pikku/error'
import { normalizedName } from '../job-applier/companies.js'
import {
  Glp1Status,
  HealthJob,
  HealthKind,
  HealthPerson,
  HomeopathyStatus,
  ProspectState,
  healthKinds,
  maxPeople,
  nextStates,
  type AddHealthProspectsInput,
  type AddHealthProspectsOutput,
  type ChangeHealthProspectInput,
  type FoundProspect,
  type HealthProspect,
} from './prospects.schemas.js'

type Db = Kysely<DB>
type Row = Selectable<JobApplierHealthProspects>

/** Many clinics have a page on these, so the host does not say which one it is. */
const shared =
  /(?:^|\.)(?:linkedin|facebook|instagram|tiktok|youtube|yelp|google|x|twitter)\.com$|(?:^|\.)(?:linktr\.ee|jameda\.de|doctolib\.[a-z]+)$/

export function siteOf(website: string | null | undefined) {
  const given = website?.trim()
  const url = given && URL.parse(/^https?:\/\//i.test(given) ? given : 'https://' + given)
  if (!url) return null
  const domain = url.hostname.toLowerCase().replace(/^www\./, '')
  return /^[^.].*\.[^.]+$/.test(domain) && !shared.test(domain)
    ? { domain, website: url.href }
    : null
}
/** A name without its punctuation and legal form, so “Example Clinic, Inc.” is “example clinic”. */
export const plainName = (name: string) =>
  normalizedName(name)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/(?: (?:inc|llc|pllc|ltd|limited|corp|gmbh|ug|ag|pc))+$/, '')

const plain = (word: string) => word.toLowerCase().replace(/[^a-z]/g, '')
const kindOf = (word: string) =>
  HealthKind.options.find((kind) => [kind, plain(healthKinds[kind])].includes(plain(word)))
const glp1Of = (word: string) =>
  Glp1Status.safeParse(/^(?:no|noevidence)$/.test(plain(word)) ? 'none' : plain(word)).data
const homeopathyOf = (word: string) => HomeopathyStatus.safeParse(plain(word)).data

const known = (value: string | null | undefined) => value?.trim() || null

class Refused extends Error {}
/** A word from a fixed list. One that is not on it is refused: dropping it would hide a mistake. */
function listed<T>(what: string, word: string | null | undefined, find: (word: string) => T) {
  const given = known(word)
  if (!given) return undefined
  const found = find(given)
  if (found === undefined) throw new Refused(`Unknown ${what}: ${given}`)
  return found
}

/** Only what is known, so an update leaves every other fact as it was. */
function factsOf(clinic: FoundProspect) {
  const name = known(clinic.name)
  if (!name) throw new Refused('It has no name')
  const site = siteOf(clinic.website)
  if (!site) throw new Refused('It has no website of its own')
  const { glp1, homeopathy, sign, sites } = clinic
  const glp1Status = listed('GLP-1 status', glp1?.status, glp1Of)
  const homeopathyStatus = listed('homeopathy status', homeopathy?.status, homeopathyOf)
  const people = clinic.people?.flatMap((each) => {
    const name = known(each.name)
    const { role, linkedin, source } = each
    return name
      ? [{ name, role: known(role), linkedin: known(linkedin), source: known(source) }]
      : []
  })
  const jobs = clinic.jobs?.flatMap((each) => {
    const title = known(each.title)
    return title ? [{ title, url: known(each.url), posted: known(each.posted) }] : []
  })
  const single = {
    kind: listed('kind', clinic.kind, kindOf),
    linkedin: known(clinic.linkedin),
    city: known(clinic.city),
    address: known(clinic.address),
    businessEmail: known(clinic.businessEmail),
    sites: known(Array.isArray(sites) ? sites.join(', ') : sites?.toString()),
    why: known(clinic.why),
    concerns: known(clinic.concerns),
  }
  return {
    ...site,
    name,
    ...(Object.fromEntries(Object.entries(single).filter(([, value]) => value)) as Partial<
      typeof single
    >),
    // A status, its evidence and its link belong together: old evidence says nothing of a new status.
    ...(glp1Status && {
      glp1Status,
      glp1Evidence: known(glp1?.evidence),
      glp1Url: known(glp1?.url),
    }),
    ...(homeopathyStatus &&
      homeopathyStatus !== 'unchecked' && {
        homeopathyStatus,
        homeopathyUrl: known(homeopathy?.url),
      }),
    ...(known(sign?.text) && {
      signText: known(sign?.text),
      signUrl: known(sign?.url),
      signDate: known(sign?.date),
    }),
    ...(people?.length && { peopleJson: JSON.stringify(people.slice(0, maxPeople)) }),
    ...(jobs?.length && { jobsJson: JSON.stringify(jobs) }),
  }
}

/**
 * Adds the clinics that are new and refreshes the facts of the others, by domain. What the person
 * decided or wrote is never in the update, except that a prepared draft fills one never written.
 */
export async function addProspects(
  db: Db,
  { checkedAt, clinics }: z.infer<typeof AddHealthProspectsInput>,
  now = Date.now(),
): Promise<z.infer<typeof AddHealthProspectsOutput>> {
  const refused: { name: string; reason: string }[] = []
  const found = clinics.flatMap((clinic) => {
    try {
      return [{ facts: factsOf(clinic), draft: known(clinic.draft) ?? '' }]
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      refused.push({ name: clinic.name, reason: error.message })
      return []
    }
  })
  return db.transaction().execute(async (tx) => {
    const before = await tx.selectFrom('jobApplierHealthProspects').select('domain').execute()
    const seen = new Set(before.map(({ domain }) => domain))
    let added = 0
    for (const { facts, draft } of found) {
      if (!seen.has(facts.domain)) added++
      seen.add(facts.domain)
      const update = { ...facts, updatedMs: now, ...(checkedAt && { checkedAt }) }
      await tx
        .insertInto('jobApplierHealthProspects')
        .values({
          ...update,
          draft,
          createdMs: now,
          // One that offers homeopathy is kept with its mark, and never proposed.
          ...(facts.homeopathyStatus === 'found' && { state: 'skipped' }),
        })
        .onConflict((c) =>
          c.column('domain').doUpdateSet((eb) => ({
            ...update,
            draft: eb
              .case()
              .when(
                eb.and([
                  eb('jobApplierHealthProspects.draftEdited', '=', 0),
                  eb('jobApplierHealthProspects.draft', '=', ''),
                ]),
              )
              .then(eb.ref('excluded.draft'))
              .else(eb.ref('jobApplierHealthProspects.draft'))
              .end(),
          })),
        )
        .execute()
    }
    return { added, updated: found.length - added, refused }
  })
}

/** The companies of the tracker, by domain and by name. Read only: a prospect never changes one. */
async function trackedCompanies(db: Db) {
  const companies = await db
    .selectFrom('jobApplierCompanies as company')
    .select((eb) => [
      'company.name',
      'company.website',
      eb
        .exists(
          eb
            .selectFrom('jobApplierJobs as job')
            .innerJoin('jobApplierOutreachLeads as lead', 'lead.jobId', 'job.jobId')
            .select('lead.profile')
            .whereRef('job.companyId', '=', 'company.companyId'),
        )
        .as('outreach'),
    ])
    .execute()
  return ({ domain, name }: Pick<Row, 'domain' | 'name'>) => {
    const same = companies.filter(
      (each) => siteOf(each.website)?.domain === domain || plainName(each.name) === plainName(name),
    )
    return same.length
      ? { company: same[0].name, outreach: same.some(({ outreach }) => !!outreach) }
      : null
  }
}

export async function readProspects(db: Db, only?: string): Promise<HealthProspect[]> {
  const [rows, tracked] = await Promise.all([
    db
      .selectFrom('jobApplierHealthProspects')
      .selectAll()
      .$if(only !== undefined, (query) => query.where('domain', '=', only!))
      .orderBy('name')
      .execute(),
    trackedCompanies(db),
  ])
  return rows.map((row) => ({
    domain: row.domain,
    website: row.website,
    name: row.name,
    linkedin: row.linkedin,
    // A kind that was taken off the list again leaves the clinic without one.
    kind: HealthKind.safeParse(row.kind).data ?? null,
    city: row.city,
    address: row.address,
    businessEmail: row.businessEmail,
    sites: row.sites,
    glp1: {
      status: Glp1Status.nullable().parse(row.glp1Status),
      evidence: row.glp1Evidence,
      url: row.glp1Url,
    },
    homeopathy: {
      status: HomeopathyStatus.parse(row.homeopathyStatus),
      url: row.homeopathyUrl,
    },
    sign: { text: row.signText, url: row.signUrl, date: row.signDate },
    people: HealthPerson.array().parse(JSON.parse(row.peopleJson)),
    jobs: HealthJob.array().parse(JSON.parse(row.jobsJson)),
    why: row.why,
    concerns: row.concerns,
    state: ProspectState.parse(row.state),
    doNotContact: !!row.doNotContact,
    notes: row.notes,
    draft: row.draft,
    contactedAt: row.contactedMs,
    repliedAt: row.repliedMs,
    checkedAt: row.checkedAt,
    createdAt: row.createdMs,
    updatedAt: row.updatedMs,
    known: tracked(row),
  }))
}

/** Saves what the person decided or wrote. */
export async function changeProspect(
  db: Db,
  { domain, state, doNotContact, notes, draft }: z.infer<typeof ChangeHealthProspectInput>,
  now = Date.now(),
): Promise<HealthProspect> {
  await db.transaction().execute(async (tx) => {
    const row = await tx
      .selectFrom('jobApplierHealthProspects')
      .select(['state', 'doNotContact', 'contactedMs', 'repliedMs'])
      .where('domain', '=', domain)
      .executeTakeFirstOrThrow(() => new NotFoundError('This clinic is not in the list.'))
    const from = ProspectState.parse(row.state)
    const moves = state !== undefined && state !== from
    if (moves) {
      if (!nextStates[from].includes(state) || (state === 'talking' && !row.contactedMs))
        throw new ConflictError('This clinic was changed meanwhile. Look at it again.')
      // A reply taken back leaves it contacted, so only a new message is refused.
      if (state === 'contacted' && !row.contactedMs && (doNotContact ?? row.doNotContact))
        throw new ConflictError('This clinic is marked “Do not contact”.')
    }
    const change = {
      ...(moves && {
        state,
        ...(state === 'kept' && { contactedMs: null, repliedMs: null }),
        ...(state === 'contacted' && { contactedMs: row.contactedMs ?? now, repliedMs: null }),
        ...(state === 'talking' && { repliedMs: row.repliedMs ?? now }),
      }),
      ...(doNotContact !== undefined && { doNotContact: Number(doNotContact) }),
      ...(notes !== undefined && { notes }),
      ...(draft !== undefined && { draft, draftEdited: 1 }),
    }
    if (Object.keys(change).length)
      await tx
        .updateTable('jobApplierHealthProspects')
        .set(change)
        .where('domain', '=', domain)
        .execute()
  })
  return (await readProspects(db, domain))[0]
}

/** A prepared draft, for a clinic that may be written to and whose draft nobody ever wrote. */
export async function fillDraft(db: Db, domain: string, draft: string) {
  const { numUpdatedRows } = await db
    .updateTable('jobApplierHealthProspects')
    .set({ draft })
    .where('domain', '=', domain)
    .where('state', 'in', ['found', 'kept'])
    .where('doNotContact', '=', 0)
    .where('draftEdited', '=', 0)
    .where('draft', '=', '')
    .executeTakeFirst()
  return numUpdatedRows > 0n
}

/** Removes the clinic with its people, the draft and the notes. */
export async function deleteProspect(db: Db, domain: string) {
  const { numDeletedRows } = await db
    .deleteFrom('jobApplierHealthProspects')
    .where('domain', '=', domain)
    .executeTakeFirst()
  return numDeletedRows > 0n
}
