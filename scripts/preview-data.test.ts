import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Database } from 'bun:sqlite'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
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
  rowCounts,
  syntheticDatabase,
  syntheticFiles,
} from '../packages/functions/test/lib/fixtures/synthetic.js'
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
  db.close()
  return { base, from, file, to: join(base, 'copy') }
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

const copy = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-env-file', script, ...args],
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
  'reads a cleanly closed database and applies pending migrations to the copy only',
  { timeout: 60_000 },
  async (t) => {
    const older = join(folder(t), 'sqlite')
    cpSync(migrations, older, { recursive: true })
    const last = readdirSync(older).toSorted().at(-1)!
    rmSync(join(older, last))
    const { from, file, to } = await source(t, older)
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
    const before = snapshot(from)
    const result = copy('--from', from, '--to', to)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(snapshot(from), before)
    const copied = new Database(join(to, 'data/pikku.db'), { readonly: true })
    assert.deepEqual(applied(copied), { total: 1 })
    assert.equal(rowCounts(copied).job_applier_inbox, 1)
    assert.equal(rowCounts(copied).job_applier_codex_runs, 2)
    copied.close()
  },
)

void test('replaces only a copy it made', { timeout: 60_000 }, async (t) => {
  const { from, to } = await source(t)
  assert.equal(copy('--from', from, '--to', to).status, 0)
  writeFileSync(join(to, 'local/profile.json'), 'edited')
  assert.equal(copy('--from', from, '--to', to).status, 0)
  assert.match(readFileSync(join(to, 'local/profile.json'), 'utf8'), /synthetic/)
})

void test(
  'follows private folders that are links without keeping a way back',
  { timeout: 60_000 },
  async (t) => {
    const { base, from, to } = await source(t)
    const outside = join(base, 'private outputs')
    renameSync(join(from, 'outputs'), outside)
    symlinkSync(outside, join(from, 'outputs'))
    const pdf = 'job-applier/42/output/pdf/Synthetic-Cover-Letter.pdf'
    const record = 'local/applications/42/letter-export.json'
    writeFileSync(join(from, record), JSON.stringify({ pdf: join(outside, pdf) }))
    assert.equal(copy('--from', from, '--to', to).status, 0)
    assert.equal(JSON.parse(readFileSync(join(to, record), 'utf8')).pdf, join(to, 'outputs', pdf))
    assert.equal(lstatSync(join(to, 'outputs')).isSymbolicLink(), false)
  },
)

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
  const refused: [string, string[], RegExp][] = [
    ['source itself', ['--from', from, '--to', from], /same folder/],
    ['source through a link', ['--from', from, '--to', link], /same folder|link/],
    ['inside the source', ['--from', from, '--to', join(from, 'copy')], /inside a source checkout/],
    [
      'inside it through a link',
      ['--from', from, '--to', join(link, 'copy')],
      /inside a source checkout/,
    ],
    ['another checkout', ['--from', from, '--to', join(other, 'copy')], /inside a source checkout/],
    ['around the source', ['--from', from, '--to', base], /contains the source|not empty/],
    ['someone else’s folder', ['--from', from, '--to', occupied], /not empty/],
    ['no source', ['--from', join(base, 'missing'), '--to', to], /source/i],
    ['no destination', ['--from', from], /--to/],
    ['a database that is absent', ['--from', other, '--to', to], /database/i],
  ]
  for (const [name, args, message] of refused) {
    const result = copy(...args)
    assert.notEqual(result.status, 0, name)
    assert.match(result.stderr, message, name)
  }
  assert.deepEqual(snapshot(base), before)
  assert.equal(existsSync(to), false)
})
