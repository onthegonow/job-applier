import test from 'node:test'
import assert from 'node:assert/strict'
import { classify, payBands, roleOf, summarize, workplaceOf } from '../src/lib/role-stats'

function job(
  changes: Partial<Parameters<typeof classify>[0]> = {},
  fields: Record<number, string> = {},
) {
  const cells = Object.assign(Array(25).fill(''), { 8: 'Remote', 13: 'Dec 16, 2026' }, fields)
  return classify({
    companyId: 'one',
    title: 'Senior AI Product Manager',
    location: 'Berlin',
    status: 'New',
    applied: '',
    compensation: null,
    ageAtCapture: null,
    cells,
    ...changes,
  })
}

void test('role groups recognize punctuation, AI and founding variants while keeping executives separate', () => {
  assert.equal(roleOf('Senior, AI Product Manager'), 'senior')
  assert.equal(roleOf('Sr. PM, Discovery'), 'senior')
  assert.equal(roleOf('Founding Product Manager'), 'pm')
  assert.equal(roleOf('Head of Product'), 'head')
  assert.equal(roleOf('Director of Product Management, Software'), 'director')
  assert.equal(roleOf('Account Executive'), 'sales')
  assert.equal(roleOf('VP of Product'), 'other')
})

void test('salary medians compare matching roles, markets, units and compensation types', () => {
  const results = summarize([
    job({ location: 'Sunnyvale', compensation: 'USD 315k–350k' }),
    job({ location: 'Berkeley', compensation: '$250,000 - $350,000' }),
    job({ location: 'SF Bay Area', compensation: 'USD 190k–210k total' }),
    job({ location: 'SF Bay Area', compensation: 'USD 190k–210k base' }),
    job({ location: 'SF Bay Area', compensation: 'EUR 140–170k' }),
    job({ location: 'London', compensation: 'USD 95k–100k' }),
    job({
      location: 'SF Bay Area',
      title: 'Head of Product',
      compensation: 'USD 220k–290k + equity',
    }),
  ])
  assert.equal(results.bands.length, 6)
  assert.deepEqual(
    results.bands.find((b) => b.count === 2),
    {
      role: 'senior',
      level: '',
      basis: 'unspecified',
      low: 282500,
      high: 350000,
      count: 2,
      currency: 'USD',
      market: 'sf-bay-area',
    },
  )
  assert.equal(results.bands.find((b) => b.currency === 'EUR')?.low, 140000)
})

void test('levels are separate pay bands, never extra jobs', () => {
  const stats = summarize([job({ compensation: 'USD 157.5k–312k L4 / 195k–377k L5' }), job()])
  assert.equal(stats.total, 2)
  assert.equal(stats.paid, 1)
  assert.deepEqual(
    stats.bands.map((b) => [b.level, b.low, b.high]),
    [
      ['L5', 195000, 377000],
      ['L4', 157500, 312000],
    ],
  )
  for (const pay of [
    '€3,500-€5,000 per month',
    'USD 40-50/hour',
    'USD 120k-140k / EUR 100k-110k',
    'USD 100k-60k',
    'undisclosed',
    'USD 100k-120k / 200k-250k',
  ]) {
    assert.deepEqual(payBands(pay), [])
  }
})

void test('weekly estimates use captured age, Monday boundaries and a six-week window', () => {
  const stats = summarize(
    [
      job({ ageAtCapture: '21 hours' }),
      job({ ageAtCapture: '2 days' }, { 13: '2026-12-16' }),
      job({ ageAtCapture: '3 days' }),
      job({ ageAtCapture: '1 week' }),
      job({ ageAtCapture: '1 month' }),
      job({ ageAtCapture: '2 months' }),
      job({ ageAtCapture: '1 day' }, { 13: 'unknown' }),
      job(),
    ],
    new Date(2026, 11, 18),
  )
  assert.deepEqual(
    stats.weeks.map((w) => w.count),
    [0, 1, 0, 0, 2, 2],
  )
})

void test('response counts exclude unsent jobs and pending responses, and count each outcome once', () => {
  const stats = summarize([
    job({}, { 21: 'Interested' }),
    job({ status: 'New' }),
    job({ status: 'Applied' }, { 21: 'No response' }),
    job({ status: 'Interviewing' }, { 20: '2026-12-16', 21: 'Call' }),
    job({ status: 'Rejected' }),
    job({ status: 'Closed', applied: '2026-11-12' }, { 20: '2026-12-12' }),
  ])
  assert.equal(stats.applied, 4)
  assert.equal(stats.replies, 3)
  assert.equal(summarize([]).applied, 0)
})
void test('interview and negotiation stages are replies, and applications only once one was sent', () => {
  const stages = ['Interview Requested', 'Interview Scheduled', 'Interview Complete']
  const unsent = summarize(stages.map((status) => job({ status })))
  assert.equal(unsent.applied, 0)
  assert.equal(unsent.replies, 0)
  const sent = summarize(stages.map((status) => job({ status, applied: '2026-11-12' })))
  assert.equal(sent.applied, 3)
  assert.equal(sent.replies, 3)
  // These stages are only reached by applying, so they count without a date.
  const reached = summarize(
    ['Offer', 'Negotiating', 'Rejected', 'Interviewing'].map((status) => job({ status })),
  )
  assert.equal(reached.applied, 4)
  assert.equal(reached.replies, 4)
})
void test('remote, mixed and undisclosed policies have different denominators from applications', () => {
  const mix = summarize(
    ['Remote', 'Hybrid', 'On-site', 'Four office days', 'Unspecified', 'Fully remote'].map(
      (value) => job({}, { 8: value }),
    ),
  )
  assert.deepEqual(
    mix.mix.map((w) => w.count),
    [2, 1, 1, 1, 1],
  )
  assert.equal(workplaceOf('Hybrid or remote'), 'hybrid')
  assert.equal(mix.total, 6)
  assert.equal(mix.companies, 1)
})
