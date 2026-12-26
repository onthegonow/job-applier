// A made-up checkout with work that must never run from a copy.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from '@pikku/migrator-sql'
import {
  SqliteMigrationExecutor,
  loadSqliteRuntime,
  type SyncSqliteDatabase,
} from '@pikku/migrator-sql/sqlite'

export const migrations = fileURLToPath(new URL('../../../../../db/sqlite', import.meta.url))
export const lead = {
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

export async function syntheticDatabase(file: string, root: string, folder = migrations) {
  mkdirSync(dirname(file), { recursive: true })
  const db = (await loadSqliteRuntime()).open(file)
  await migrate(new SqliteMigrationExecutor(db), folder)
  db.exec('pragma journal_mode=wal')
  const old = Date.now() - 86_400_000
  db.exec(`
    insert into job_applier_companies(company_id,name,website,research_key,research_due)
      values('${company}','Example','https://example.com','${'b'.repeat(64)}',${old});
    insert into job_applier_jobs(job_id,company_id,title,listing_url,source,location,details_json)
      values('42','${company}','Head of Product','https://linkedin.com/jobs/view/42/','LinkedIn','Berlin','{}'),
            ('43','${company}','Lead PM','https://linkedin.com/jobs/view/43/','LinkedIn','Berlin','{}');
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
