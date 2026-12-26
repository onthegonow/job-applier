import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { InterviewItem } from '../../src/interviews/interview.schemas.js'
import { localApp } from '../lib/fixtures/local-app.js'

const clean = readFileSync(new URL('./fixtures/clean.txt', import.meta.url), 'utf8')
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
  const row = { id, jobId: null, round: '', title: 'Screen', startedAt: null, state: 'none' }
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
