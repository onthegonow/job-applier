import assert from 'node:assert/strict'
import { test } from 'node:test'
import { searchProfile } from '../src/job-applier/job-search.js'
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
  const roles = ['Product Manager']
  assert.equal(preliminaryScore(lead, profile, roles), 75)
  for (const direct of ['1', '8']) {
    assert.equal(preliminaryScore({ ...lead, details: { direct } }, profile, roles), 85)
  }
  assert.equal(
    preliminaryScore(
      { ...lead, company: 'Example', details: { industry: 'Series A', fit: '3' } },
      profile,
      roles,
    ),
    37,
  )
})

void test('triage follows the saved role types and locations of any profession', () => {
  const search = {
    roles: ['Chief of Staff', 'Marketing Manager'],
    locations: ['Pennsylvania'],
    workplaces: ['onsite' as const],
    queries: [],
  }
  const score = (title: string, location: string, workplace = '') =>
    preliminaryScore(
      { title, location, company: 'Example', details: { workplace } },
      searchProfile(search),
      search.roles,
    )
  assert.equal(score('Chief of Staff to the CEO', 'Philadelphia, PA'), 76)
  assert.equal(score('Senior Marketing Manager', 'Pennsylvania, United States'), 76)
  assert.equal(score('Senior AI Product Manager', 'Philadelphia, PA'), 48)
  // Remote work was not asked for, so it earns nothing for its place.
  assert.equal(score('Chief of Staff', 'United States', 'Remote'), 56)
})
