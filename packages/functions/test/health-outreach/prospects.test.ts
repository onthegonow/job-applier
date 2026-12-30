import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addProspects,
  changeProspect,
  deleteProspect,
  readProspects,
} from '../../src/health-outreach/prospects.js'
import type { FoundProspect } from '../../src/health-outreach/prospects.schemas.js'
import { clinics, fullClinic, likelyClinic } from '../lib/fixtures/areas/health.js'
import { workspace } from '../lib/fixtures/workspace.js'

const domain = 'longevity.example'

void test('a clinic is known by its domain, and an update never touches what the person did', async (t) => {
  const db = await workspace(t)
  const add = (found: FoundProspect[], now: number) =>
    addProspects(db, { checkedAt: '2026-12-30', clinics: found }, now)
  const read = async () => (await readProspects(db, domain))[0]
  assert.deepEqual(await add(clinics, 1), { added: 3, updated: 0, refused: [] })

  // The same company as in the tracker, by name, whatever its website and legal form.
  const all = await readProspects(db)
  assert.deepEqual(
    all.map((each) => [each.domain, each.kind, each.glp1.status, each.known]),
    [
      ['skin.example', 'dermatology', 'likely', null],
      [domain, 'preventive', 'yes', null],
      ['zorblatt-clinic.example', 'medspa', 'none', { company: 'Zorblatt Tools', outreach: true }],
    ],
  )

  await changeProspect(db, { domain, state: 'kept', notes: 'Call first' }, 2)
  // A prepared draft fills an empty one, and nothing replaces it afterwards.
  const again = { ...fullClinic, website: 'http://LONGEVITY.example', sites: 4 }
  await add([{ ...again, draft: 'Prepared' }], 3)
  await add([{ ...again, draft: 'Another' }], 4)
  assert.equal((await read()).draft, 'Prepared')
  await changeProspect(db, { domain, draft: '' }, 5)
  await changeProspect(db, { domain, state: 'contacted' }, 6)
  await changeProspect(db, { domain, state: 'talking', doNotContact: true }, 7)
  const before = await read()

  // Everything unknown, and a new status whose evidence is not known.
  const { name, website } = fullClinic
  const less = { name, website, glp1: { status: 'likely' }, people: [], city: null, draft: 'Third' }
  assert.deepEqual(await add([less], 8), { added: 0, updated: 1, refused: [] })
  assert.deepEqual(await read(), {
    ...before,
    website,
    glp1: { status: 'likely', evidence: null, url: null },
    updatedAt: 8,
  })
  assert.deepEqual(
    [before.state, before.doNotContact, before.notes, before.draft, before.sites],
    ['talking', true, 'Call first', '', '4'],
  )
  assert.deepEqual([before.contactedAt, before.repliedAt], [6, 7])

  // One that cannot be saved says why, and does not keep the others out.
  const wrong = [
    { name: 'No site', website: null },
    { name: 'Shared', website: 'https://www.linkedin.com/in/synthetic-clinic/' },
    { ...likelyClinic, name: 'Odd', kind: 'Bakery' },
  ]
  const { refused, ...counts } = await add([...wrong, likelyClinic], 9)
  assert.deepEqual(counts, { added: 0, updated: 1 })
  assert.deepEqual(
    refused.map((each) => each.reason),
    ['It has no website of its own', 'It has no website of its own', 'Unknown kind: Bakery'],
  )
})

void test('a message is recorded once it may be sent, and a clinic goes with its people', async (t) => {
  const db = await workspace(t)
  await addProspects(db, { clinics: [fullClinic] }, 1)
  await changeProspect(db, { domain, doNotContact: true })
  await assert.rejects(changeProspect(db, { domain, state: 'contacted' }), /Do not contact/)
  await assert.rejects(changeProspect(db, { domain, state: 'talking' }), /changed meanwhile/)
  await changeProspect(db, { domain, doNotContact: false, state: 'contacted' }, 2)
  const undone = await changeProspect(db, { domain, state: 'kept' }, 3)
  assert.deepEqual([undone.state, undone.contactedAt], ['kept', null])
  assert.equal(await deleteProspect(db, domain), true)
  assert.equal(await deleteProspect(db, domain), false)
  assert.deepEqual(await readProspects(db), [])
})
