// A made-up checkout with work that must never run from a copy.
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from '@pikku/migrator-sql'
import {
  SqliteMigrationExecutor,
  loadSqliteRuntime,
  type SyncSqliteDatabase,
} from '@pikku/migrator-sql/sqlite'
import { createCoercionPlugin } from '@pikku/kysely'
import { BunSqliteDatabase, createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import migrator from '@pikku/migrator-sql/package.json' with { type: 'json' }
import { coercionMap } from '#job-db/coercion.gen.js'
import type { DB } from '#job-db/schema.gen.js'

export const migrations = fileURLToPath(new URL('../../../../../db/sqlite', import.meta.url))
export const lead = {
  // Read already, so the app does not ask about them at launch.
  ...{ company: '', relation: 'unknown' as const },
  id: 'https://www.linkedin.com/in/synthetic-person/',
  name: 'Synthetic Person',
  role: 'Recruiter',
  connection: 'connected',
  text: 'Synthetic message',
  state: 'queued',
  revision: '00000000-0000-4000-8000-000000000001',
}

const company = 'a'.repeat(64)
const state = JSON.stringify({
  completed: [],
  status: 'Saved',
  applied: '',
  selected: false,
  notes: '',
  lead: '',
  profile: '',
  message: '',
  requests: [],
  lastAction: '',
})

function put(root: string, path: string, data: unknown) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2))
}

export function syntheticFiles(root: string) {
  put(root, 'outputs/opportunity-scout/jobs.json', {
    '42': {
      id: '42',
      company: 'Example',
      title: 'Head of Product',
      url: 'https://linkedin.com/jobs/view/42/',
      versions: [{ path: 'archive/42/0001-a.html', hash: 'a', saved: '2026-01-01T00:00:00Z' }],
    },
  })
  put(root, 'outputs/opportunity-scout/archive/42/0001-a.html', '<article>Synthetic</article>')
  put(root, 'outputs/job-applier/42/output/pdf/Synthetic-Cover-Letter.pdf', '%PDF synthetic')
  put(root, 'local/applications/42/letter-export.json', {
    pdf: join(root, 'outputs/job-applier/42/output/pdf/Synthetic-Cover-Letter.pdf'),
  })
  put(root, 'local/profile.json', { synthetic: true })
  put(root, 'local/outreach/queue.json', {
    deadline: 1,
    boards: { '42': { account: 'https://www.linkedin.com/in/synthetic-me/', leads: [lead] } },
  })
}

let folder = ''
/** A name for a file that is removed when this test file ends. */
export function scratchFile(name = '') {
  // The next file in this process finds the temporary folder empty.
  if (!existsSync(folder)) {
    const made = mkdtempSync(join(tmpdir(), 'job-applier-database-'))
    process.on('exit', () => rmSync(made, { recursive: true, force: true }))
    folder = made
  }
  return join(folder, crypto.randomUUID() + name)
}
/** The app's migrations up to, but not including, the named one. */
export function migrationsBefore(name: string) {
  const older = scratchFile()
  mkdirSync(older)
  for (const file of readdirSync(migrations))
    if (file < name) copyFileSync(join(migrations, file), join(older, file))
  return older
}
/** Runs Pikku's own migrator, as a launch does. */
export async function applyMigrations(file: string, from = migrations) {
  const db = (await loadSqliteRuntime()).open(file)
  try {
    await migrate(new SqliteMigrationExecutor(db), from)
  } finally {
    db.close()
  }
}
// Read once in each process: migrations never change while tests run.
const versions = new Map<string, string>()
function versionOf(folder: string) {
  let version = versions.get(folder)
  if (!version) {
    const hash = createHash('sha256').update(migrator.version)
    for (const name of readdirSync(folder).sort())
      hash.update(`\0${name}\0`).update(readFileSync(join(folder, name)))
    versions.set(folder, (version = hash.digest('hex')))
  }
  return version
}
/**
 * Writes a database that takes long to build and is the same for every test. Every test file runs in
 * a process or realm of its own, so the result is kept in the temporary folder of the machine, under
 * a name that its migrations, the migrator's version and `also` give.
 */
export async function keptDatabase(
  file: string,
  also: Buffer[],
  build: (file: string) => Promise<void>,
  from = migrations,
) {
  mkdirSync(dirname(file), { recursive: true })
  const hash = createHash('sha256').update(versionOf(from))
  for (const part of also) hash.update('\0').update(part)
  const name = hash.digest('hex') + '.db'
  const kept = join(process.env.JOB_APPLIER_TEST_CACHE ?? tmpdir(), name)
  if (!existsSync(kept)) {
    const first = scratchFile('.db')
    await build(first)
    mkdirSync(dirname(kept), { recursive: true })
    // Another worker may do the same now. A rename leaves one whole file, whoever is last.
    const own = `${kept}.${crypto.randomUUID()}`
    copyFileSync(first, own)
    renameSync(own, kept)
  }
  copyFileSync(kept, file)
}
/** Writes an empty database with every migration. */
export const migratedFile = (file: string, from = migrations) =>
  keptDatabase(file, [], (first) => applyMigrations(first, from), from)

/** An empty app database. The caller closes it. */
export async function freshDatabase(file = scratchFile('.db')) {
  await migratedFile(file)
  const db = openDatabase(file)
  // Nothing here outlives its test, so it need not reach the disk.
  await sql`pragma synchronous=off`.execute(db)
  return db
}
/** An empty app database for one test. */
export async function appDatabase(t: { after(done: () => Promise<void>): void }) {
  const db = await freshDatabase()
  t.after(() => db.destroy())
  return db
}
// A test asks the same few hundred questions thousands of times, and compiling them anew was an
// eighth of its time. Each connection keeps those it has compiled.
type Compiled = ReturnType<BunSqliteDatabase['prepare']>
const compiled = new WeakMap<BunSqliteDatabase, Map<string, Compiled>>()
const { prepare } = BunSqliteDatabase.prototype
BunSqliteDatabase.prototype.prepare = function (text) {
  if (!/^(?:select|insert|update|delete|with)\b/i.test(text)) return prepare.call(this, text)
  let kept = compiled.get(this)
  if (!kept) compiled.set(this, (kept = new Map()))
  let statement = kept.get(text)
  if (!statement) kept.set(text, (statement = prepare.call(this, text)))
  return statement
}
/** Opens a database as the app does. */
export const openDatabase = (filename: string) =>
  createBunSqliteKysely<DB>({ filename, plugins: [createCoercionPlugin({ map: coercionMap })] })

export async function syntheticDatabase(file: string, root: string, folder = migrations) {
  await migratedFile(file, folder)
  const db = (await loadSqliteRuntime()).open(file)
  const old = Date.now() - 86_400_000
  // Read already for who hires. A test can also ask for the tables from before that.
  const read = existsSync(join(folder, '0078-posted-for.sql'))
    ? `update job_applier_jobs set posted_for_source='archive/42/0001-a.html' where job_id='42';`
    : ''
  db.exec(`
    insert into job_applier_companies(company_id,name,website,research_key,research_due)
      values('${company}','Example','https://example.com','${'b'.repeat(64)}',${old});
    insert into job_applier_jobs(job_id,company_id,title,listing_url,source,location,details_json)
      values('42','${company}','Head of Product','https://linkedin.com/jobs/view/42/','LinkedIn','Berlin','{}'),
            ('43','${company}','Lead PM','https://linkedin.com/jobs/view/43/','LinkedIn','Berlin','{}');
    ${read}
    insert into job_applier_applications(job_id,data_json,version) values('42','${state}',0),('43','${state}',0);
    insert into job_applier_codex_runs(request_id,job_id,kind,state,attempts,updated_at)
      values('00000000-0000-4000-8000-000000000011','42','fill','queued',0,${old}),('00000000-0000-4000-8000-000000000012','43','download','running',1,${old});
    insert into workflow_runs(workflow_run_id,workflow,status,input,wire)
      values('running-workflow','dispatchCodex','running','{"jobId":"43","requestId":"00000000-0000-4000-8000-000000000012"}','{}'),
            ('suspended-workflow','reviewApplication','suspended','{"id":"42"}','{}'),
            ('sleeping-send','linkedinOutreach','running','{"mode":"send"}','{}'),
            ('interrupted-find','linkedinOutreach','running','{"mode":"find"}','{}');
    insert into workflow_step(workflow_step_id,workflow_run_id,step_name,rpc_name,data,status,lease_expires_at)
      values('interrupted-step','running-workflow','Run','runCodexTurn','{"jobId":"43","requestId":"00000000-0000-4000-8000-000000000012"}','running',${old}),
            ('sleeping-step','sleeping-send','Collect simultaneous approvals',null,'{"duration":"15s"}','scheduled',null);
    insert into job_applier_inbox(mailbox,last_attempt) values('synthetic@example.com',0);
    insert into job_applier_catalog_rows(tab,record_id,local_row,cells_json,baseline_json)
      values('Job Requirements','synthetic-requirement',2,'["synthetic-requirement","Local","qualification","42","[]","[]","2026-01-01"]','["synthetic-requirement","Sheet","qualification","42","[]","[]","2026-01-01"]');
    insert into job_applier_catalog_sync(id,queued_revision) values('application-catalogs',3);
  `)
  db.prepare(
    'insert into job_applier_submissions(job_id,submitted_at,snapshot_json) values(?,?,?)',
  ).run('43', '2026-01-01', JSON.stringify({ pdf: join(root, 'outputs/job-applier/43.pdf') }))
  return db
}

/** The same people, jobs and Sheet rows, with none of the unfinished work. Nothing left in it names
 * its folder or the time, so it is built once and then only copied. */
export const quietDatabase = (file: string) =>
  keptDatabase(file, [readFileSync(import.meta.filename)], async (first) => {
    const db = await syntheticDatabase(first, dirname(first))
    db.exec(`delete from job_applier_codex_runs; delete from workflow_step; delete from workflow_runs;
      delete from job_applier_submissions; delete from job_applier_inbox;
      delete from job_applier_catalog_sync; update job_applier_companies set research_due=null`)
    db.close()
  })

export function rowCounts(db: Pick<SyncSqliteDatabase, 'prepare'>) {
  const tables = db
    .prepare(
      "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name",
    )
    .all() as { name: string }[]
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (db.prepare(`select count(*) total from "${name}"`).get() as { total: number }).total,
    ]),
  )
}
