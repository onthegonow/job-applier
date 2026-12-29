import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { ConsoleLogger } from '@pikku/core/services'
import { LocalContent } from '@pikku/core/services/local-content'
import {
  importTranscript,
  importTranscriptFile,
  mapInterview,
  removeInterview,
  transcriptUpload,
} from '../../src/interviews/interview-store.js'
import { parseTranscriptText } from '../../src/interviews/transcript-text.js'
import { addApplication } from '../lib/fixtures/areas/applications.js'
import { freshDatabase } from '../lib/fixtures/synthetic.js'
import type { InterviewItem } from '../../src/interviews/interview.schemas.js'
import { localApp } from '../lib/fixtures/local-app.js'

const clean = readFileSync(new URL('./fixtures/clean.txt', import.meta.url), 'utf8')
const transcript = (patch = {}) => ({ ...parseTranscriptText('Screen.txt', clean), ...patch })

async function setup(t: { after: (fn: () => unknown) => void }) {
  const db = await freshDatabase()
  const root = mkdtempSync(join(tmpdir(), 'interviews-'))
  const content = new LocalContent(
    { localFileUploadPath: root, uploadUrlPrefix: '/upload', assetUrlPrefix: '/content' },
    new ConsoleLogger(),
    'test-signing-key',
  )
  t.after(async () => {
    await db.destroy()
    rmSync(root, { recursive: true, force: true })
  })
  const upload = async (text: string | Uint8Array, name = 'Screen.txt') => {
    const { fileKey } = await transcriptUpload(content, name, 'text/plain')
    await content.writeFile({
      bucket: 'files',
      key: fileKey,
      stream: Readable.from([Buffer.from(text)]),
    })
    return { fileKey, name }
  }
  const files = () => content.listFilesByPrefix('files', 'interviews/')
  return { db, content, upload, files }
}
type Setup = Awaited<ReturnType<typeof setup>>

const application = (db: Setup['db'], status: string, statusSetAt?: number) =>
  addApplication(db, '42', { status, statusSetAt, notes: 'kept' })
const state = async (db: Setup['db']) => {
  const row = await db.selectFrom('jobApplierApplications').selectAll().executeTakeFirstOrThrow()
  return { ...JSON.parse(row.dataJson), version: row.version }
}

void test('the same transcript imports once and a new revision joins the same interview', async (t) => {
  const { db } = await setup(t)
  const first = await importTranscript(db, transcript({ source: 'fathom', externalId: 'm1' }))
  assert.equal(first.duplicate, false)
  assert.deepEqual(await importTranscript(db, transcript({ source: 'fathom', externalId: 'm1' })), {
    id: first.id,
    duplicate: true,
  })
  assert.deepEqual(
    await importTranscript(
      db,
      transcript({ source: 'fathom', externalId: 'm1', revision: '2', title: 'Fixed' }),
    ),
    { id: first.id, duplicate: false },
  )
  const interviews = await db.selectFrom('jobApplierInterviews').selectAll().execute()
  assert.deepEqual(
    interviews.map((i) => [i.id, i.title, i.jobId, i.extractionState]),
    [[first.id, 'Fixed', null, 'none']],
  )
  assert.equal((await db.selectFrom('jobApplierTranscripts').selectAll().execute()).length, 2)
})

void test('an uploaded file is kept, with its key on the row', async (t) => {
  const { db, content, upload, files } = await setup(t)
  const file = await upload(clean, 'Acme screen.txt')
  const { fileKey } = file
  const first = await importTranscriptFile(db, content, file)
  assert.equal(first.duplicate, false)
  const row = await db.selectFrom('jobApplierTranscripts').selectAll().executeTakeFirstOrThrow()
  assert.equal(row.fileKey, fileKey)
  assert.equal(JSON.parse(row.dataJson).title, 'Acme screen')
  // A repeat of the same call keeps the file; a second upload of the same words does not.
  assert.deepEqual(await importTranscriptFile(db, content, file), {
    id: first.id,
    duplicate: true,
  })
  assert.equal((await importTranscriptFile(db, content, await upload(clean))).duplicate, true)
  assert.deepEqual(await files(), [fileKey])
})

void test('a file uploaded after the same words were pasted is attached to them', async (t) => {
  const { db, content, upload, files } = await setup(t)
  await importTranscript(db, transcript())
  const file = await upload(clean)
  const { fileKey } = file
  assert.equal((await importTranscriptFile(db, content, file)).duplicate, true)
  const row = await db.selectFrom('jobApplierTranscripts').selectAll().executeTakeFirstOrThrow()
  assert.equal(row.fileKey, fileKey)
  assert.deepEqual(await files(), [fileKey])
})

void test('empty, binary and foreign files are refused and leave nothing behind', async (t) => {
  const { db, content, upload, files } = await setup(t)
  for (const bytes of ['', new Uint8Array([0xff, 0xfe, 0, 1]), 'PK\u0003\u0004\0\0'])
    await assert.rejects(importTranscriptFile(db, content, await upload(bytes)))
  for (const fileKey of ['resumes/secret.pdf', 'interviews/../x.txt', await missingKey(content)])
    await assert.rejects(importTranscriptFile(db, content, { fileKey, name: 'a.txt' }), /upload/i)
  await assert.rejects(transcriptUpload(content, 'call.docx', 'text/plain'), /txt/i)
  assert.deepEqual(await files(), [])
  assert.equal((await db.selectFrom('jobApplierInterviews').selectAll().execute()).length, 0)
})
const missingKey = async (content: Setup['content']) =>
  (await transcriptUpload(content, 'never-sent.txt', 'text/plain')).fileKey

void test('mapping a finished interview marks the application Interview Complete', async (t) => {
  const { db } = await setup(t)
  await application(db, 'Interview Scheduled', 1000)
  const before = await state(db)
  const { id } = await importTranscript(db, transcript({ endedAt: '2026-12-01T10:00:00Z' }))
  await mapInterview(db, { interviewId: id, jobId: '42', round: ' Recruiter call ' })
  const after = await state(db)
  assert.equal(after.status, 'Interview Complete')
  // Mail is replayed over the baseline, so a later email must start from here.
  assert.deepEqual(after.baseline, { status: 'Interview Complete', at: after.statusSetAt })
  assert.equal(after.statusSetAt, Date.parse('2026-12-01T10:00:00Z'))
  assert.equal(after.notes, 'kept')
  assert.equal(after.version, 2)
  const row = await db.selectFrom('jobApplierInterviews').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([row.jobId, row.round, row.mappedBy], ['42', 'Recruiter call', 'user'])
  await mapInterview(db, { interviewId: id, jobId: '42', round: 'Recruiter call' })
  assert.equal((await state(db)).version, 2)
  await mapInterview(db, { interviewId: id, jobId: null, round: '' })
  const unmapped = await db.selectFrom('jobApplierInterviews').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([unmapped.jobId, unmapped.mappedBy], [null, null])
  // Taking it off again puts the earlier status back, and all that belongs to it.
  assert.deepEqual(await state(db), { ...before, version: 3 })
  // A status that was set again since stays, even the same one.
  await mapInterview(db, { interviewId: id, jobId: '42', round: '' })
  const again = { ...(await state(db)), statusSetAt: 5, baseline: { status: after.status, at: 5 } }
  const { version: _, ...data } = again
  await db
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify(data) })
    .execute()
  await mapInterview(db, { interviewId: id, jobId: null, round: '' })
  assert.deepEqual(await state(db), again)
})

void test('the status only moves when the existing rule allows it', async (t) => {
  const cases: [string, number | undefined, string | null, string][] = [
    ['Applied', undefined, null, 'Interview Complete'],
    ['Interview Requested', 1000, null, 'Interview Complete'],
    ['Rejected', 1000, null, 'Rejected'],
    ['Offer', 1000, null, 'Offer'],
    ['Interview Scheduled', undefined, null, 'Interview Scheduled'],
    [
      'Interview Scheduled',
      Date.parse('2026-12-10'),
      '2026-12-01T10:00:00Z',
      'Interview Scheduled',
    ],
    ['Interview Scheduled', 1000, null, 'Interview Scheduled'],
    ['Applied', undefined, '2999-01-01T00:00:00Z', 'Applied'],
  ]
  for (const [status, statusSetAt, endedAt, expected] of cases) {
    const { db } = await setup(t)
    await application(db, status, statusSetAt)
    const { id } = await importTranscript(db, transcript({ endedAt }))
    await mapInterview(db, { interviewId: id, jobId: '42', round: '' })
    assert.equal((await state(db)).status, expected, `${status} ${statusSetAt} ${endedAt}`)
  }
})

void test('the storage key holds nothing from the file name', async (t) => {
  const { content } = await setup(t)
  const { fileKey } = await transcriptUpload(content, 'Alex Example offer.VTT', 'text/vtt')
  assert.match(fileKey, /^interviews\/[0-9a-f-]{36}\.vtt$/)
})

void test('mapping to a missing role or interview changes nothing', async (t) => {
  const { db } = await setup(t)
  const { id } = await importTranscript(db, transcript())
  await assert.rejects(mapInterview(db, { interviewId: id, jobId: '42', round: '' }), /not found/i)
  await assert.rejects(
    mapInterview(db, { interviewId: 'nope', jobId: null, round: '' }),
    /not found/i,
  )
})

void test('deleting removes the rows and files, and can be repeated after stopping halfway', async (t) => {
  const { db, content, upload, files } = await setup(t)
  const { id } = await importTranscriptFile(db, content, await upload(clean))
  const other = await importTranscriptFile(db, content, await upload('Alex: another call'))
  for (const interviewId of [id, other.id])
    await db
      .insertInto('jobApplierInterviewItems')
      .values({ interviewId, id: 'q1', position: 0, type: 'question', dataJson: '{}' })
      .execute()
  const failing = Object.create(content) as typeof content
  failing.deleteFile = async () => false
  await assert.rejects(removeInterview(db, failing, id), /could not delete/i)
  assert.equal((await db.selectFrom('jobApplierTranscripts').selectAll().execute()).length, 2)
  // Stopped after the file went but before the rows did.
  const row = await db
    .selectFrom('jobApplierTranscripts')
    .select('fileKey')
    .where('interviewId', '=', id)
    .executeTakeFirstOrThrow()
  await content.deleteFile({ bucket: 'files', key: row.fileKey! })
  await removeInterview(db, content, id)
  await removeInterview(db, content, id)
  for (const table of ['jobApplierTranscripts', 'jobApplierInterviewItems'] as const)
    assert.deepEqual(
      (await db.selectFrom(table).select('interviewId').execute()).map((r) => r.interviewId),
      [other.id],
    )
  assert.equal((await db.selectFrom('jobApplierInterviews').selectAll().execute()).length, 1)
  assert.equal((await files()).length, 1)
})

const item = (id: string, type: InterviewItem['type']): InterviewItem => ({
  id,
  type,
  text: 'Synthetic ' + type,
  quotes: [{ segmentId: 0, text: 'words' }],
  parts: [{ text: 'All of it', state: 'unanswered' }],
  answer: null,
  speakerInferred: false,
})

void test('the page adds, reads, attaches and deletes an interview', async (t) => {
  const app = await localApp(t, { synthetic: true })
  await app.start()
  assert.deepEqual(await app.post('/interviews/list', {}), { interviews: [] })

  const pasted = { title: 'Screen', text: clean }
  const { id } = await app.post('/interviews/import-text', pasted)
  assert.deepEqual(await app.post('/interviews/import-text', pasted), { id, duplicate: true })
  const row = { id, jobId: null, round: '', title: 'Screen', startedAt: null }
  assert.deepEqual(await app.post('/interviews/list', {}), { interviews: [row] })

  // Stored out of order, shown in the order they came up.
  for (const [position, type] of [
    [1, 'requirement'],
    [0, 'question'],
  ] as const)
    await app.db
      .insertInto('jobApplierInterviewItems')
      .values({
        interviewId: id,
        id: 'item-' + position,
        position,
        type,
        dataJson: JSON.stringify(item('item-' + position, type)),
      })
      .execute()
  const read = await app.post('/interviews/read', { interviewId: id })
  assert.deepEqual(
    read.items.map((each: InterviewItem) => each.type),
    ['question', 'requirement'],
  )
  assert.equal(read.segments[0].id, 0)

  await app.post('/interviews/attach', { interviewId: id, jobId: null, round: 'Screen' })
  const listed = await app.post('/interviews/list', {})
  assert.equal(listed.interviews[0].round, 'Screen')

  await app.post('/interviews/delete', { interviewId: id })
  assert.deepEqual(await app.post('/interviews/list', {}), { interviews: [] })
  assert.equal((await app.request('POST', '/interviews/read', { interviewId: id })).status, 404)
})
