import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { replaceMain } from '../../src/job-applier/drafts.js'
import { resumeBase } from '../../src/job-applier/resume-base.js'
import { jobIds } from '../lib/fixtures/areas/applications.js'
import { bakerReading } from '../lib/fixtures/areas/documents.js'
import { callText, reading, readingScores } from '../lib/fixtures/areas/interviews.js'
import { dataFolder, eventually, page } from '../lib/fixtures/flows/calls.js'

const jobId = jobIds.applied
// The filled tracker has this call already. One more turn makes it another one.
const lastTurn = 'Turn 109, thank you.'
const text = `${callText}\nAlex Example: ${lastTurn}`
const answered = reading.items.filter(({ answer }) => answer)
const count = (type: string) => reading.items.filter((item) => item.type === type).length

export type InterviewRef = { interviewId: string }

export const hasAUsResume = pikkuScenarioStep<void, { region: string }>({
  name: 'hasAUsResume',
  description: 'has a main résumé that backs up some answers',
  default: async () => {
    await replaceMain('us', resumeBase(bakerReading, 'us'), dataFolder())
    return { region: 'us' }
  },
})

export const addsATranscript = pikkuScenarioStep<void, InterviewRef & { before: string[] }>({
  name: 'addsATranscript',
  description: 'pastes the transcript of an interview, says which job it is for, and pastes again',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { interviews } = await post('/interviews/list', {})
    const paste = { title: 'Second call', text }
    const { id, duplicate } = await post('/interviews/import-text', paste)
    assert.equal(duplicate, false)
    await post('/interviews/attach', { interviewId: id, jobId, round: 'Second round' })
    assert.deepEqual(await post('/interviews/import-text', paste), { id, duplicate: true })
    return { interviewId: id, before: interviews.map((each) => JSON.stringify(each)) }
  },
})

export const tasksHoldTheWholeCall = pikkuScenarioStep<
  { prompts: string[] },
  { withoutContacts: boolean }
>({
  name: 'tasksHoldTheWholeCall',
  description: 'the tasks held the whole call and the résumé, without contact details',
  default: async (_services, { prompts }) => {
    const [asked, scored] = prompts
    assert.ok(asked.includes(lastTurn), 'the whole call is read')
    assert.ok(scored.includes(bakerReading.summary[0]), 'the résumé is evidence')
    assert.ok(!scored.includes(bakerReading.contacts[0].text), 'without contact details')
    return { withoutContacts: true }
  },
})

export const seesTheInterviewScored = pikkuScenarioStep<InterviewRef, { scores: number }>({
  name: 'seesTheInterviewScored',
  description: 'sees the questions and requirements of the call, with a score for each answer',
  virtualUser: true,
  default: async (_services, { interviewId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const now = await eventually('the scores', async () => {
      const now = await post('/interviews/read', { interviewId })
      assert.ok(['reading', 'done'].includes(now.state), now.state)
      assert.ok(['nothing', 'scoring', 'done'].includes(now.review.state), now.review.state)
      return now.review.state === 'done' && now
    })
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
    return { scores: scores.length }
  },
})

export const seesWhatToPrepare = pikkuScenarioStep<
  InterviewRef & { before: string[] },
  { needs: number }
>({
  name: 'seesWhatToPrepare',
  description: 'sees what to prepare for the job, and the earlier call as it was',
  virtualUser: true,
  default: async (_services, { interviewId, before }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const prep = await post('/interviews/prep', { jobId })
    assert.deepEqual(
      prep.rounds.map((each) => [each.interviewId, each.read, each.questions, each.requirements]),
      [[interviewId, true, count('question'), count('requirement')]],
    )
    assert.equal(prep.practise[0].id, '12', 'the question without an answer comes first')
    assert.equal(prep.needs.length, count('requirement'))
    const { interviews } = await post('/interviews/list', {})
    assert.deepEqual(
      interviews.filter(({ id }) => id !== interviewId).map((each) => JSON.stringify(each)),
      before,
      'the earlier call is as it was',
    )
    return { needs: prep.needs.length }
  },
})
