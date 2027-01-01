// Who a job is really with. A marketplace, an agency or a recruiter can post a job for somebody
// else: then it is no opportunity at the company on the posting. What the person says wins.
import type { Kysely, Transaction } from 'kysely'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { NotFoundError } from '#pikku/error'
import type { DB } from '#job-db/schema.gen.js'
import { companyIdFor } from '../job-applier/companies.js'
import type { PostedFor, WhoHiresInput } from './employers.schemas.js'

type Db = Kysely<DB> | Transaction<DB>

/** As it is stored. `{}` is a job of the company itself, or one whose posting does not say. */
const Stored = z.object({
  client: z.string().nullish(),
  named: z.boolean().optional(),
  quote: z.string().optional(),
  posted: z.boolean().optional(),
})
export type Stored = z.infer<typeof Stored>
type Columns = { postedForJson: string | null; postedForChoiceJson: string | null }

/** Who the job was posted for, or null when it is a job of the company on the posting. */
export function postedForOf(row: Columns | undefined): PostedFor | null {
  const json = row?.postedForChoiceJson ?? row?.postedForJson
  if (!json) return null
  const { posted, client = null, named = false, quote } = Stored.parse(JSON.parse(json))
  if (!posted) return null
  return {
    ...{ client, named, byPerson: !!row?.postedForChoiceJson },
    ...(quote && { quote }),
    ...(named && client && { clientId: companyIdFor(client) }),
  }
}
export async function postedFor(db: Db, jobId: string) {
  return postedForOf(
    await db
      .selectFrom('jobApplierJobs')
      .select(['postedForJson', 'postedForChoiceJson'])
      .where('jobId', '=', jobId)
      .executeTakeFirst(),
  )
}

/** One sentence on who the job is with. */
export const clientNote = (company: string, { client, named }: PostedFor) =>
  named
    ? `${company} only posted this job. The person hired works for its client, ${client}.`
    : `${company} only posted this job. The person hired works for a client of it that the posting does not name${client ? `: ${client}` : ''}.`

/** The same for an assistant that writes about the job, with what follows from it. */
export const clientRules = (company: string, client: PostedFor) =>
  [
    clientNote(company, client),
    `The client is the employer here, and ${company} is not. Never write that the applicant wants to work at ${company} or join it, or what draws them to it, and never give a fact about ${company} as one about the client. ${company} may only be named as who posted the job or passes the application on.`,
    client.named
      ? 'Where the employer is named, name the client.'
      : 'Never guess who the client is. Speak of the work itself, and of the client only as it is described here.',
  ].join(' ')
/** Those rules for one job, or nothing when it is with the company on the posting. */
export async function rulesFor(db: Db, jobId: string, company: string) {
  const client = await postedFor(db, jobId)
  return client ? clientRules(company, client) : undefined
}

/**
 * Keeps one fact about a job. Drafts that nobody changed or approved were written for the other
 * employer, so they are written again. True when who the job is with is another one than before.
 */
export async function keepPostedFor(
  tx: Db,
  jobId: string,
  columns: Partial<Columns> & { postedForSource?: string | null },
) {
  const before = await postedFor(tx, jobId)
  await tx.updateTable('jobApplierJobs').set(columns).where('jobId', '=', jobId).execute()
  const now = await postedFor(tx, jobId)
  // The same table as for employers, so it is looked up once, when somebody opens it.
  if (now?.clientId && now.client)
    await tx
      .insertInto('jobApplierCompanies')
      .values({ companyId: now.clientId, name: now.client })
      .onConflict((c) => c.column('companyId').doNothing())
      .execute()
  if (!!before === !!now && before?.client === now?.client) return false
  const untouched = await tx
    .selectFrom('jobApplierOutreachLeads')
    .select('profile')
    .where('jobId', '=', jobId)
    .where('state', '=', 'draft')
    .whereRef('text', '=', 'draft')
    .where('changeReason', 'is', null)
    .execute()
  for (const { profile } of untouched)
    await tx
      .updateTable('jobApplierOutreachLeads')
      .set({ text: '', draft: null, draftFrom: null, revision: randomUUID() })
      .where('jobId', '=', jobId)
      .where('profile', '=', profile)
      .execute()
  return true
}

/** What the person says of it. It stays, whatever a later reading finds. */
export async function saveWhoHires(
  db: Kysely<DB>,
  { jobId, hires, client }: z.infer<typeof WhoHiresInput>,
) {
  const choice: Stored =
    hires === 'company' ? {} : { posted: true, client: client || null, named: hires === 'named' }
  return db.transaction().execute(async (tx) => {
    await tx
      .selectFrom('jobApplierJobs')
      .select('jobId')
      .where('jobId', '=', jobId)
      .executeTakeFirstOrThrow(() => new NotFoundError('Opportunity not found.'))
    await keepPostedFor(tx, jobId, { postedForChoiceJson: JSON.stringify(choice) })
    return postedFor(tx, jobId)
  })
}
