import assert from 'node:assert/strict'
import { test } from 'node:test'
import { searchProfile } from '../src/job-applier/job-search.js'
import { preliminaryScore } from '../src/job-applier/preliminary.js'
import { otherRole, roleOf } from '../src/job-applier/title-groups.js'

const search = {
  roles: ['Registered Nurse', 'Nurse', 'Electric'],
  targets: [
    { name: 'Nursing', titles: ['Registered Nurse'] },
    { name: 'Nurse', titles: ['Nurse'] },
    { name: 'Electric', titles: ['Electric'] },
  ],
  industries: ['Home Care'],
  locations: ['Pennsylvania'],
  workplaces: ['onsite' as const],
  keywords: ['Intensive Care'],
  exclude: ['Nurse Recruiter', 'Intern'],
  queries: [],
}

void test('triage uses the person’s own profile, caps network credit and avoids unconfirmed funding', () => {
  const profile = {
    weights: { fit: 45, network: 10, priority: 20, location: 10 },
    networkCap: 1,
    priority: ['Hospitals', 'Series A'],
    markets: { London: 1 },
  }
  const score = (details: Record<string, string>) =>
    preliminaryScore(
      { title: 'Senior Nurse', location: 'London, UK', company: 'Example', details },
      profile,
      search,
    )
  assert.equal(score({ industry: 'Hospitals' }), 66)
  for (const direct of ['1', '8']) assert.equal(score({ industry: 'Hospitals', direct }), 76)
  assert.equal(score({ industry: 'Series A', fit: '3' }), 37)
})

void test('triage follows the saved search of any profession', () => {
  const score = (title: string, location: string, workplace = '', wanted = search) =>
    preliminaryScore(
      { title, location, company: 'Example', details: { workplace } },
      searchProfile(wanted),
      wanted,
    )
  assert.equal(score('Registered Nurse, Nights', 'Philadelphia, PA'), 76)
  assert.equal(score('Nurse, Intensive Care', 'Pennsylvania, United States'), 90)
  // An industry they look for counts like a keyword.
  assert.equal(score('Nurse, Home Care', 'Philadelphia, PA'), 90)
  assert.equal(score('Senior Product Manager', 'Philadelphia, PA'), 48)
  // A title to leave out needs its whole words.
  assert.equal(score('Nurse Recruiter', 'Philadelphia, PA'), 48)
  assert.equal(score('Internal Nurse', 'Philadelphia, PA'), 76)
  // Remote work was not asked for, so it earns nothing for its place, until it is.
  assert.equal(score('Nurse', 'United States', 'Remote'), 56)
  assert.equal(score('Nurse', 'United States', 'Remote', { ...search, workplaces: [] }), 76)
  // Without a place, anywhere is fine.
  assert.equal(score('Nurse', 'Lyon, France', '', { ...search, locations: [] }), 76)
})

void test('a title belongs to the most exact of the person’s role types', () => {
  const group = (title: string) => roleOf(title, search.targets)
  assert.deepEqual(['Senior Registered Nurse', 'School Nurse', 'Electrician', 'Chef'].map(group), [
    'Nursing',
    'Nurse',
    'Electric',
    otherRole,
  ])
  assert.equal(roleOf('Registered Nurse', []), otherRole)
})
