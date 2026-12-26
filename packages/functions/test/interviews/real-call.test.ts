// Replays a real interview and the assistant's saved answer about it, with no assistant running.
// Both files hold a private conversation, so they stay in the main checkout's ignored `local`
// folder, which every worktree shares. Without them, as on GitHub, these tests are skipped.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { importTranscript } from '../../src/interviews/interview-store.js'
import { ReadingAnswer, saveReading } from '../../src/interviews/read-transcript.js'
import { parseTranscriptText } from '../../src/interviews/transcript-text.js'
import { freshDatabase } from '../lib/fixtures/synthetic.js'

const git = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
  cwd: import.meta.dirname,
  encoding: 'utf8',
}).trim()
const folder = join(dirname(git), 'local/fixtures/interview-call')
const needs = (...names: string[]) => ({
  skip: names.every((name) => existsSync(join(folder, name))) ? false : 'no private fixture here',
})
const file = (name: string) => readFileSync(join(folder, name), 'utf8')
const call = () => parseTranscriptText('Real call', file('transcript.txt'))

void test('a real call keeps every turn and its speaker', needs('transcript.txt'), () => {
  const lines = file('transcript.txt').trim().split('\n')
  const { segments } = call()
  // Counts only, so a failure never prints what was said.
  assert.equal(segments.length, lines.length)
  assert.equal(segments.filter((each) => !each.speaker).length, 0)
})

void test(
  'a saved reading of a real call is stored whole',
  needs('transcript.txt', 'answer.json'),
  async (t) => {
    const db = await freshDatabase()
    t.after(() => db.destroy())
    const transcript = call()
    const { id: interviewId } = await importTranscript(db, transcript)
    const answer = ReadingAnswer.parse(JSON.parse(file('answer.json')))
    const saved = await saveReading(db, { interviewId, revision: transcript.revision }, answer)
    assert.deepEqual(saved, { saved: answer.items.length, leftOut: 0 })
    const types = new Set(answer.items.map((item) => item.type))
    assert.deepEqual([...types].sort(), ['question', 'requirement'])
  },
)
