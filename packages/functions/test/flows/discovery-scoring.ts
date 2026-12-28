// Discovery: captured postings come in through the local form, the workflow saves them, and the
// assistant scores them by what the person ranked. The job list then has them with their scores.
import assert from 'node:assert/strict'
import { listingOf, listings, order, scores } from '../lib/fixtures/areas/discovery.js'
import type { Ctx, Flow } from './runner.js'

/**
 * The posting without any known factor has no total. The search estimates it by its title:
 * 70 × 4 / 5 for the fit and 20 for the place. The assistant's own fit of 2 then gives 48.
 */
const [estimate, rated] = [76, 48]

type Asked = {
  jobId: string
  title: string
  company: string
  location: string
  posting: string | null
}
const preferences = { salary: 'At least €100,000 a year', location: 'Germany' }

/** What the assistant does with one batch of postings: the form of the link, then the workflow. */
async function discover(ctx: Ctx, postings: object[]) {
  const { api } = ctx
  const { batchId, path } = await api.post('/scout/intakes', {})
  // The page opens it at the address of the API itself.
  const link = path.replace(/^\/api\//, '/')
  const form = await api.request('GET', link)
  assert.equal(form.status, 200)
  assert.match(String(form.body), /<form method="post">.*<textarea name="jobs"/s)
  const saved = await api.request(
    'POST',
    link,
    new URLSearchParams({ jobs: JSON.stringify(postings) }),
  )
  assert.match(String(saved.body), new RegExp(`Saved ${postings.length} postings to ${batchId}`))
  return { batchId, jobIds: await archive(ctx, batchId) }
}
async function archive({ api, until }: Ctx, batchId: string) {
  const { runId } = await api.post('/job-applier/runs/discovery', { batchId })
  type Run = { status: string; error?: string; output?: { jobIds: string[] } }
  const run = await until('the discovery run', async () => {
    const { body } = await api.request('GET', '/job-applier/runs/' + runId)
    const now = body as Run
    assert.notEqual(now.status, 'failed', String(now.error))
    return now.status === 'completed' && now
  })
  return run.output!.jobIds
}

export const discoveryScoring: Flow = {
  name: 'discovery-scoring',
  title: 'Found postings are saved, scored and listed',
  // This person has no weights of their own in a file. The search gives them.
  prepare: async ({ put }) => void put('app/local/profile.json', 'null'),
  async run(ctx) {
    const { api, assistant, step, until } = ctx
    const asked: Asked[][] = []
    assistant.on({
      name: 'score',
      kind: 'text',
      when: /Judge how well each job below fits this person/,
      answer: ({ prompt }) => {
        const { jobs, ...given } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n{') + 1))
        assert.deepEqual(given.preferences, preferences)
        asked.push(jobs)
        return {
          jobs: (jobs as Asked[]).map(({ jobId, company, title }) => ({
            jobId,
            // The posting that the app takes in from the data folder is none of the listings.
            ...(listingOf(company, title)?.scores ?? scores(50, 50)),
          })),
        }
      },
    })
    const tracked = async () => (await api.post('/editor/tracker', {})).jobs
    const scored = (count: number) =>
      until('the scores', async () => {
        const { jobs } = await api.tool<{ jobs: { scored: number; waiting: number } }>(
          'readSearchPriorities',
        )
        return jobs.scored === count && !jobs.waiting
      })

    await step('the person ranks what matters', async () => {
      await api.tool('saveSearchPriorities', { ranking: order, preferences })
    })
    const before = await until('the posting of the data folder', async () => {
      const jobs = await tracked()
      return jobs.some(({ id }) => id === '42') && jobs
    })
    // One posting is there already, and waits for its score like the new ones.
    const { batchId, jobIds } = await step('take in the postings', () =>
      discover(
        ctx,
        listings.map(({ posting }) => posting),
      ),
    )
    assert.equal(new Set(jobIds).size, listings.length)
    await step('score them', () => scored(listings.length + 1))

    await step('read back the list', async () => {
      const jobs = await tracked()
      assert.equal(jobs.length, before.length + listings.length)
      for (const [i, { posting, review, total, scores: factors }] of listings.entries()) {
        const job = jobs.find(({ id }) => id === jobIds[i])!
        const [company] = posting.header.split('\n')
        assert.deepEqual([job.company, job.title, job.url], [company, posting.title, posting.url])
        assert.deepEqual(
          [job.status, job.downloaded, job.hiddenFromTracker],
          ['New', true, undefined],
        )
        assert.deepEqual([job.triage?.total, job.triage?.factors], [total, factors], posting.title)
        assert.deepEqual([job.score, job.preliminary], total ? [total, false] : [estimate, true])
        assert.equal(job.location, review.location)
      }
      // The assistant had each posting whole, with its place, and every one once.
      const given = asked.flat().filter(({ jobId }) => jobIds.includes(jobId))
      assert.deepEqual(given.map(({ jobId }) => jobId).sort(), [...jobIds].sort())
      for (const { company, title, location, posting } of given) {
        const listing = listingOf(company, title)!
        assert.equal(location, listing.review.location)
        assert.equal(
          posting?.replace(/\s+/g, ' '),
          listing.posting.body.replace(/\s+/g, ' ').trim(),
        )
      }
    })

    const questions = asked.length
    await step('the same batch again', async () => {
      assert.deepEqual(await archive(ctx, batchId), jobIds)
      await scored(listings.length + 1)
      assert.equal((await tracked()).length, before.length + listings.length)
      assert.equal(asked.length, questions, 'nothing is asked twice')
    })

    await step('the assistant’s notes on each posting', async () => {
      const reviews = Object.fromEntries(listings.map(({ review }, i) => [jobIds[i], review]))
      const { reviewedIds } = await api.post('/scout/review', { batchId, reviews })
      assert.deepEqual([...reviewedIds].sort(), [...jobIds].sort())
      // They state the pay and the way of working, so the scores are asked for once more.
      await until('the scores with the notes', async () => {
        const again = asked.slice(questions).flat()
        return again.length === listings.length
      })
      await scored(listings.length + 1)
      const jobs = await tracked()
      for (const [i, { review, total }] of listings.entries()) {
        const job = jobs.find(({ id }) => id === jobIds[i])!
        assert.deepEqual([job.compensation, job.status], [review.pay ?? null, 'New'])
        assert.equal(job.score, total ?? rated)
        assert.equal(job.triage?.total, total)
      }
    })
  },
}
