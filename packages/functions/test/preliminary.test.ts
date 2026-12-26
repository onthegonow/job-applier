import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preliminaryScore } from '../src/job-applier/preliminary.js'

void test('triage uses the profile, caps network credit and avoids unconfirmed funding', () => {
  const profile = {
    weights: { fit: 45, network: 10, priority: 20, location: 10 },
    networkCap: 1,
    priority: ['Pharmaceuticals', 'Series A'],
    markets: { London: 1 },
  }
  const lead = {
    title: 'Senior AI Product Manager',
    location: 'London, UK',
    company: 'GSK',
    details: {},
  }
  assert.equal(preliminaryScore(lead, profile), 75)
  for (const direct of ['1', '8']) {
    assert.equal(preliminaryScore({ ...lead, details: { direct } }, profile), 85)
  }
  assert.equal(
    preliminaryScore(
      { ...lead, company: 'Example', details: { industry: 'Series A', fit: '3' } },
      profile,
    ),
    37,
  )
  assert.equal(preliminaryScore(lead), null)
})
