import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { ResearchTicket } from './company.schemas.js'

type Ticket = z.infer<typeof ResearchTicket>

/** One lookup per submission. A new submission has a new key. */
export const researchOnce = (ticket: Ticket) => ({
  workflow: 'researchCompany',
  key: 'company-research:' + ticket.idempotencyKey,
  again: 'never' as const,
})

export async function settleResearch(db: Kysely<DB>, ticket: Ticket) {
  await db
    .updateTable('jobApplierCompanies')
    .set({ researchDue: null })
    .where('companyId', '=', ticket.companyId)
    .where('researchKey', '=', ticket.idempotencyKey)
    .execute()
  return { saved: false }
}
