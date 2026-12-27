import type { Kysely, Transaction } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'

type Db = Kysely<DB> | Transaction<DB>

/** Every tracked job's ID, title and employer. */
export const trackedJobs = (db: Db) =>
  db
    .selectFrom('jobApplierJobs as j')
    .innerJoin('jobApplierCompanies as c', 'c.companyId', 'j.companyId')
    .select(['j.jobId', 'j.title', 'c.name as company'])

export const trackedJob = (db: Db, jobId: string) =>
  trackedJobs(db).where('j.jobId', '=', jobId).executeTakeFirst()
