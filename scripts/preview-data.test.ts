import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Database } from 'bun:sqlite'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  migrations,
  migrationsBefore,
  rowCounts,
  syntheticDatabase,
  syntheticFiles,
} from '../packages/functions/test/lib/fixtures/synthetic.js'
import { previewData } from './preview-data.js'
import { previewMarker } from '../packages/functions/src/lib/preview.js'

const script = join(import.meta.dirname, 'preview-data.ts')

function walk(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    return entry.isDirectory() ? [path, ...walk(path)] : [path]
  })
}
const snapshot = (folder: string) =>
  Object.fromEntries(
    walk(folder)
      .filter((path) => lstatSync(path).isFile())
      .map((path) => [
        path.slice(folder.length),
        createHash('sha256').update(readFileSync(path)).digest('hex') +
          ':' +
          statSync(path).mtimeMs,
      ]),
  )

function folder(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'job applier copy ')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  return base
}

async function source(t: TestContext, migrationFolder = migrations) {
  const base = folder(t)
  const from = join(base, 'source checkout')
  mkdirSync(join(from, '.git'), { recursive: true })
  syntheticFiles(from)
  const file = join(from, '.pikku-runtime/dev.db')
  const db = await syntheticDatabase(file, from, migrationFolder)
  // As the app leaves it.
  db.exec('pragma journal_mode=wal')
  db.close()
  return { base, from, file, to: join(base, 'copy') }
}

// The same data as SQLite keeps it by default, with a rollback journal instead of WAL.
function withoutWal(file: string) {
  const db = new Database(file)
  db.query('vacuum into ?').run(file + '.plain')
  db.close()
  for (const end of ['-wal', '-shm']) rmSync(file + end, { force: true })
  renameSync(file + '.plain', file)
  assert.equal(readFileSync(file)[18], 1)
}

// The writer is another process, as the live server is.
async function openWriter(t: TestContext, file: string) {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `const {Database}=require('bun:sqlite');const db=new Database(${JSON.stringify(file)});
       db.exec("insert into job_applier_subscribers(session_id,last_sequence) values('committed',1)");
       db.exec("begin immediate; insert into job_applier_subscribers(session_id,last_sequence) values('uncommitted',2)");
       console.log('ready');setInterval(()=>{},1000)`,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  t.after(() => child.kill('SIGKILL'))
  await new Promise((resolve) => child.stdout.once('data', resolve))
}

const copy = (...args: string[]) => run([], args)
function run(options: string[], args: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-env-file', ...options, script, ...args],
    {
      encoding: 'utf8',
      env: { HOME: process.env.HOME, PATH: process.env.PATH },
    },
  )
  return { status, stdout, stderr }
}

void test(
  'copies a database with an open writer and leaves every source file alone',
  { timeout: 60_000 },
  async (t) => {
    const { from, file, to } = await source(t)
    for (const [path, data] of Object.entries({
      '.env': 'BETTER_AUTH_SECRET=live-secret-value',
      'local/sheet.json': '{"spreadsheet":"live-sheet-id"}',
      'local/.env.local': 'live-secret-value',
      'local/unknown-folder/private.json': '{}',
      'local/private-backups/a.json': '{}',
      'local/signing/key.p12': 'live-secret-value',
      'local/toolchain/a': 'a',
      'local/release/a': 'a',
      'local/application-writes/42/a.json': '{}',
      'local/sheet-writes/a.json': '{}',
      'local/lead/binding.json': '{}',
      'local/inbox/intakes/a.json': '{}',
      'local/applications/42/.pikku-application.lock/x': '',
      'local/applications/42/.half.tmp': '',
      'local/applications/42/key.pem': 'live-secret-value',
    })) {
      mkdirSync(join(from, path, '..'), { recursive: true })
      writeFileSync(join(from, path), data)
    }
    symlinkSync(join(from, 'local/profile.json'), join(from, 'local/applications/42/linked.json'))
    symlinkSync('/etc/hosts', join(from, 'local/applications/42/outside.json'))
    await openWriter(t, file)
    const before = snapshot(from)
    assert.ok(existsSync(file + '-wal') && existsSync(file + '-shm'))

    const result = copy('--from', from, '--to', to)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(snapshot(from), before)

    const copied = new Database(join(to, 'data/pikku.db'))
    assert.deepEqual(copied.query('pragma integrity_check').all(), [{ integrity_check: 'ok' }])
    const original = new Database(file, { readonly: true })
    assert.deepEqual(rowCounts(copied), rowCounts(original))
    const runs =
      'select request_id,state,attempts,updated_at from job_applier_codex_runs order by 1'
    assert.deepEqual(copied.query(runs).all(), original.query(runs).all())
    original.close()
    assert.deepEqual(copied.query('select session_id from job_applier_subscribers').all(), [
      { session_id: 'committed' },
    ])

    // Stored paths point into the copy.
    const pdf = 'outputs/job-applier/42/output/pdf/Synthetic-Cover-Letter.pdf'
    const read = (path: string) => JSON.parse(readFileSync(join(to, path), 'utf8'))
    assert.equal(read('local/applications/42/letter-export.json').pdf, join(to, pdf))
    const stored = copied
      .query<{ snapshot_json: string }, []>('select snapshot_json from job_applier_submissions')
      .get()!
    assert.equal(JSON.parse(stored.snapshot_json).pdf, join(to, 'outputs/job-applier/43.pdf'))
    copied.close()

    const files = walk(to)
    for (const path of files) {
      const info = lstatSync(path)
      assert.equal(info.isSymbolicLink(), false, path)
      assert.equal(info.mode & 0o777, info.isDirectory() ? 0o700 : 0o600, path)
      if (info.isFile()) {
        const data = readFileSync(path)
        assert.equal(
          data.includes('live-secret-value') || data.includes('live-sheet-id'),
          false,
          path,
        )
        assert.equal(data.includes(from + '/'), false, path)
      }
    }
    assert.equal(statSync(to).mode & 0o777, 0o700)
    const names = files
      .filter((path) => statSync(path).isFile())
      .map((path) => path.slice(to.length + 1))
    assert.deepEqual(
      names.toSorted(),
      [
        'data/' + previewMarker,
        'data/pikku.db',
        previewMarker,
        'local/applications/42/letter-export.json',
        'local/applications/42/linked.json',
        'local/outreach/queue.json',
        'local/profile.json',
        'outputs/job-applier/42/output/pdf/Synthetic-Cover-Letter.pdf',
        'outputs/opportunity-scout/archive/42/0001-a.html',
        'outputs/opportunity-scout/jobs.json',
        'preview.env',
      ].toSorted(),
    )

    // Editing the copy cannot reach the source.
    writeFileSync(join(to, 'local/applications/42/linked.json'), 'edited')
    writeFileSync(join(to, 'local/profile.json'), 'edited')
    const edit = new Database(join(to, 'data/pikku.db'))
    edit.exec("update job_applier_codex_runs set state='done'")
    edit.close()
    assert.deepEqual(snapshot(from), before)

    // The output has counts and settings, never content or generated secrets.
    assert.match(result.stdout, /job_applier_codex_runs\s+2\b/)
    assert.match(result.stdout, /Total size/)
    for (const line of [
      `JOB_APPLIER_ROOT='${to}'`,
      `PIKKU_DATA_DIR='${join(to, 'data')}'`,
      `PIKKU_DATABASE_FILE='${join(to, 'data/pikku.db')}'`,
      `JOB_APPLIER_RUNTIME_DB='${join(to, 'data/pikku.db')}'`,
      'JOB_APPLIER_PREVIEW=1',
    ])
      assert.ok(result.stdout.includes(line), line)
    const secret = /BETTER_AUTH_SECRET='([^']{32,})'/.exec(
      readFileSync(join(to, 'preview.env'), 'utf8'),
    )![1]!
    for (const hidden of [secret, 'Synthetic', 'synthetic@example.com'])
      assert.equal(result.stdout.includes(hidden), false, hidden)
  },
)

void test(
  'reads a cleanly closed database, migrates only the copy, and replaces a copy it made, following linked folders',
  { timeout: 60_000 },
  async (t) => {
    const last = readdirSync(migrations).toSorted().at(-1)!
    const { base, from, file, to } = await source(t, migrationsBefore(last))
    const db = new Database(file)
    const tracking = db
      .query<{ name: string }, []>("select name from sqlite_master where name like '%migration%'")
      .get()!.name
    const applied = (at: Database) =>
      at.query(`select count(*) total from "${tracking}" where name=?`).get(last)
    assert.deepEqual(applied(db), { total: 0 })
    db.exec('pragma wal_checkpoint(truncate)')
    db.close()
    rmSync(file + '-wal', { force: true })
    rmSync(file + '-shm', { force: true })
    // An earlier copy, since edited.
    mkdirSync(join(to, 'local'), { recursive: true })
    writeFileSync(join(to, previewMarker), '{}')
    writeFileSync(join(to, 'local/profile.json'), 'edited')
    // A private folder that is a link is followed, and nothing in the copy leads back to it.
    const outside = join(base, 'private outputs')
    renameSync(join(from, 'outputs'), outside)
    symlinkSync(outside, join(from, 'outputs'))
    const pdf = 'job-applier/42/output/pdf/Synthetic-Cover-Letter.pdf'
    const record = 'local/applications/42/letter-export.json'
    writeFileSync(join(from, record), JSON.stringify({ pdf: join(outside, pdf) }))
    const before = [snapshot(from), snapshot(outside)]
    const result = copy('--from', from, '--to', to)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual([snapshot(from), snapshot(outside)], before)
    const copied = new Database(join(to, 'data/pikku.db'), { readonly: true })
    assert.deepEqual(applied(copied), { total: 1 })
    assert.equal(rowCounts(copied).job_applier_inbox, 1)
    assert.equal(rowCounts(copied).job_applier_codex_runs, 2)
    copied.close()
    assert.match(readFileSync(join(to, 'local/profile.json'), 'utf8'), /synthetic/)
    assert.equal(JSON.parse(readFileSync(join(to, record), 'utf8')).pdf, join(to, 'outputs', pdf))
    assert.equal(lstatSync(join(to, 'outputs')).isSymbolicLink(), false)
  },
)

// Outside WAL mode a reader's lock makes a live write fail, and that write could be
// the record that a message was sent.
void test(
  'never makes a live write fail when the database is not in WAL mode',
  { timeout: 90_000 },
  async (t) => {
    const { base, from, file, to } = await source(t)
    withoutWal(file)
    const db = new Database(file)
    db.exec(`
      create table first_half(n integer); insert into first_half values(0);
      create table ballast(data blob);
      with recursive c(i) as (select 1 union all select i+1 from c where i<150)
        insert into ballast select randomblob(100000) from c;
      create table second_half(n integer); insert into second_half values(0)`)
    db.close()
    const writer = spawn(
      process.execPath,
      [
        '-e',
        `const {Database}=require('bun:sqlite');const {readdirSync}=require('node:fs');const db=new Database(${JSON.stringify(file)});
         db.exec('pragma busy_timeout=0');let done=0,failed=0;
         // It writes without a rest, so the first copy always overlaps a write. A disk that can
         // clone finds its moment between two writes. Others copy byte by byte and need the
         // rests that start once that first copy has been seen.
         const clones=process.platform==='darwin';let seen=0;
         const copying=()=>readdirSync(${JSON.stringify(base)},{recursive:true}).some((name)=>String(name).endsWith('.clone'));
         setInterval(()=>{if(!clones&&!seen&&copying())seen=Date.now();
           if(seen&&Date.now()-seen>100&&Date.now()%200>100)return;try{db.exec('begin immediate;update first_half set n=n+1;update second_half set n=n+1;commit');done++}
           catch{failed++;try{db.exec('rollback')}catch{}}
           if(done===1)console.log('ready')},3);
         process.on('SIGTERM',()=>{console.log(JSON.stringify({done,failed}));process.exit(0)})`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    t.after(() => writer.kill('SIGKILL'))
    let output = ''
    writer.stdout.on('data', (chunk) => (output += chunk))
    await new Promise((resolve) => writer.stdout.once('data', resolve))
    const child = spawn(process.execPath, ['--no-env-file', script, '--from', from, '--to', to], {
      env: { HOME: process.env.HOME, PATH: process.env.PATH },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let errors = ''
    child.stderr.on('data', (chunk) => (errors += chunk))
    const status = await new Promise((resolve) => child.once('close', resolve))
    writer.kill('SIGTERM')
    await new Promise((resolve) => writer.once('close', resolve))
    const { done, failed } = JSON.parse(output.split('ready\n').at(-1)!)
    assert.equal(failed, 0, `${failed} of ${done + failed} live writes failed`)
    assert.ok(done > 20, String(done))
    assert.equal(status, 0, errors)
    const copied = new Database(join(to, 'data/pikku.db'), { readonly: true })
    assert.deepEqual(copied.query('pragma integrity_check').all(), [{ integrity_check: 'ok' }])
    const value = (table: string) =>
      copied.query<{ n: number }, []>(`select n from ${table}`).get()!.n
    assert.ok(value('first_half') > 0)
    assert.equal(value('first_half'), value('second_half'))
    copied.close()
    assert.deepEqual(readdirSync(join(to, 'data')).toSorted(), [previewMarker, 'pikku.db'])
  },
)

void test('gives up clearly when the live database never rests', { timeout: 60_000 }, async (t) => {
  const { base, from, file, to } = await source(t)
  withoutWal(file)
  writeFileSync(file + '-journal', 'unfinished')
  const before = snapshot(base)
  // The command tries for 30 seconds. Its clock runs a thousand times faster here.
  const quick = join(folder(t), 'quick.mjs')
  writeFileSync(quick, 'const now = Date.now; Date.now = () => now() * 1000')
  const result = run(['--preload', quick], ['--from', from, '--to', to])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /kept changing|unfinished journal/)
  assert.deepEqual(snapshot(base), before)
})

void test('refuses unsafe destinations without touching them', { timeout: 60_000 }, async (t) => {
  const { base, from, to } = await source(t)
  const occupied = join(base, 'occupied')
  mkdirSync(occupied)
  writeFileSync(join(occupied, 'keep.txt'), 'keep')
  const other = join(base, 'other checkout')
  mkdirSync(join(other, '.git'), { recursive: true })
  const link = join(base, 'link')
  symlinkSync(from, link)
  const before = snapshot(base)
  const refused: [string, string, string, RegExp][] = [
    ['source itself', from, from, /same folder/],
    ['source through a link', from, link, /same folder|link/],
    ['inside the source', from, join(from, 'copy'), /inside a source checkout/],
    ['inside it through a link', from, join(link, 'copy'), /inside a source checkout/],
    ['another checkout', from, join(other, 'copy'), /inside a source checkout/],
    ['around the source', from, base, /contains the source|not empty/],
    ['no source', join(base, 'missing'), to, /source/i],
    ['a database that is absent', other, to, /database/i],
  ]
  // The copy sets the umask of its process, which this one shares.
  const umask = process.umask()
  t.after(() => process.umask(umask))
  for (const [name, source, target, message] of refused)
    await assert.rejects(previewData(source, target), { message }, name)
  // The command itself says why and fails.
  for (const [args, message] of [
    [['--from', from, '--to', occupied], /not empty/],
    [['--from', from], /--to/],
  ] as const) {
    const result = copy(...args)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, message)
  }
  assert.deepEqual(snapshot(base), before)
  assert.equal(existsSync(to), false)
})
