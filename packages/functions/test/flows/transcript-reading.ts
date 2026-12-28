// A transcript of an interview: the person pastes it and says which job it belongs to, the
// assistant finds the questions and requirements in it and then scores the answers.
import assert from 'node:assert/strict'
import { replaceMain } from '../../src/job-applier/drafts.js'
import { resumeBase } from '../../src/job-applier/resume-base.js'
import { jobIds } from '../lib/fixtures/areas/applications.js'
import { bakerReading } from '../lib/fixtures/areas/documents.js'
import { callText, reading, readingScores } from '../lib/fixtures/areas/interviews.js'
import type { Flow } from './runner.js'

const jobId = jobIds.applied
// The filled tracker has this call already. One more turn makes it another one.
const lastTurn = 'Turn 109, thank you.'
const text = `${callText}\nAlex Example: ${lastTurn}`
const invented = { ...reading.items[0], quotes: [{ segmentId: 0, text: 'Nobody said this.' }] }
const answered = reading.items.filter(({ answer }) => answer)
const count = (type: string) => reading.items.filter((item) => item.type === type).length

export const transcriptReading: Flow = {
  name: 'transcript-reading',
  title: 'A person adds the transcript of an interview and learns what to prepare',
  prepare: ({ root }) => replaceMain('us', resumeBase(bakerReading, 'us'), root),
  async run({ api, assistant, step, until }) {
    assistant.on({
      name: 'read',
      kind: 'text',
      when: /You read the transcript of one job interview/,
      answer: { items: [...reading.items, invented] },
    })
    assistant.on({
      name: 'score',
      kind: 'text',
      when: /You are an interview coach/,
      answer: readingScores,
    })
    const before = (await api.post('/interviews/list', {})).interviews

    const interviewId = await step('add the transcript', async () => {
      const paste = { title: 'Second call', text }
      const { id, duplicate } = await api.post('/interviews/import-text', paste)
      assert.equal(duplicate, false)
      await api.post('/interviews/attach', { interviewId: id, jobId, round: 'Second round' })
      assert.deepEqual(await api.post('/interviews/import-text', paste), { id, duplicate: true })
      return id
    })
    const read = () => api.post('/interviews/read', { interviewId })

    const now = await step('read and score', () =>
      until('the scores', async () => {
        const now = await read()
        assert.ok(['reading', 'done'].includes(now.state), now.state)
        assert.ok(['nothing', 'scoring', 'done'].includes(now.review.state), now.review.state)
        return now.review.state === 'done' && now
      }),
    )
    assert.deepEqual(assistant.names(), ['read', 'score'], 'each is asked once')
    const [asked, scored] = assistant.answered
    assert.ok(asked.prompt.includes(lastTurn), 'the whole call is read')
    assert.ok(scored.prompt.includes(bakerReading.summary[0]), 'the résumé is evidence')
    assert.ok(!scored.prompt.includes(bakerReading.contacts[0].text), 'without contact details')

    await step('read back what the pages show', async () => {
      assert.deepEqual([now.jobId, now.round, now.state], [jobId, 'Second round', 'done'])
      assert.equal(now.leftOut, 1, 'a quote nobody said is left out')
      assert.deepEqual(
        now.items.map(({ id: _, ...item }) => item),
        reading.items,
      )
      const { scores, unscored, nextRound } = now.review
      assert.deepEqual(
        scores.map(({ itemId, score }) => [itemId, score]),
        readingScores.scores.map(({ itemId, score }) => [itemId, score]),
      )
      assert.deepEqual([scores.length, unscored], [answered.length, 0])
      assert.deepEqual(
        scores.filter(({ example }) => example).map(({ itemId }) => itemId),
        ['1'],
        'only an example that the résumé backs up is kept',
      )
      assert.deepEqual(nextRound, {
        ...{ rework: ['12', '5', '9', '2', '6'], uncovered: ['1', '10'] },
        ...{ followUps: readingScores.followUps, prepare: readingScores.prepare },
      })

      const prep = await api.post('/interviews/prep', { jobId })
      assert.deepEqual(
        prep.rounds.map((each) => [
          ...[each.interviewId, each.read, each.questions, each.requirements],
        ]),
        [[interviewId, true, count('question'), count('requirement')]],
      )
      assert.equal(prep.practise[0].id, '12', 'the question without an answer comes first')
      assert.equal(prep.needs.length, count('requirement'))

      const { interviews } = await api.post('/interviews/list', {})
      assert.deepEqual(
        interviews.filter(({ id }) => id !== interviewId),
        before,
        'the earlier call is as it was',
      )
    })
  },
}
