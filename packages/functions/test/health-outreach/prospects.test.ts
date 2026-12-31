import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  addProspects,
  changeProspect,
  deleteProspect,
  fillDraft,
  linkCompany,
  readProspects,
} from '../../src/health-outreach/prospects.js'
import { companyIdFor, lookupOf, saveResearch } from '../../src/job-applier/companies.js'
import type { FoundProspect } from '../../src/health-outreach/prospects.schemas.js'
import type { ClinicSearch } from '../../src/health-outreach/find-clinics.schemas.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { storedTask } from '../../src/providers/stored-task.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import {
  clinics,
  clinicSearch,
  fullClinic,
  likelyClinic,
  readWebsite,
  trackedClinic,
} from '../lib/fixtures/areas/health.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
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

  await changeProspect(db, { domain, status: 'In review', notes: 'Call first' }, 2)
  // A prepared draft fills an empty one, and nothing replaces it afterwards.
  const again = { ...fullClinic, website: 'http://LONGEVITY.example', sites: 4 }
  await add([{ ...again, draft: 'Prepared' }], 3)
  await add([{ ...again, draft: 'Another' }], 4)
  assert.equal((await read()).draft, 'Prepared')
  await changeProspect(db, { domain, draft: '' }, 5)
  await changeProspect(db, { domain, status: 'Applied' }, 6)
  await changeProspect(db, { domain, status: 'Interview Requested', doNotContact: true }, 7)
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
    [before.status, before.doNotContact, before.notes, before.draft, before.sites],
    ['Interview Requested', true, 'Call first', '', '4'],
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
  await assert.rejects(changeProspect(db, { domain, status: 'Applied' }), /Do not contact/)
  await changeProspect(db, { domain, doNotContact: false, status: 'Applied' }, 2)
  // An answer has a date only after a message, and closing keeps both.
  await changeProspect(db, { domain, status: 'Rejected' }, 3)
  const closed = await changeProspect(db, { domain, status: 'Closed' }, 4)
  assert.deepEqual([closed.contactedAt, closed.repliedAt], [2, 3])
  const undone = await changeProspect(db, { domain, status: 'New' }, 5)
  assert.deepEqual([undone.contactedAt, undone.repliedAt], [null, null])
  assert.equal(await deleteProspect(db, domain), true)
  assert.equal(await deleteProspect(db, domain), false)
  assert.deepEqual(await readProspects(db), [])
})

void test('a prepared draft never replaces words, and never goes to a clinic that is left out', async (t) => {
  const db = await workspace(t)
  const homeopathic = { ...likelyClinic, homeopathy: { status: 'found' as const, url: null } }
  await addProspects(db, { clinics: [fullClinic, homeopathic] })
  const fill = (to = domain) => fillDraft(db, to, 'Prepared')
  assert.equal((await readProspects(db, 'skin.example'))[0].status, 'New')
  assert.equal(await fill('skin.example'), false)
  await changeProspect(db, { domain, doNotContact: true })
  assert.equal(await fill(), false)
  await changeProspect(db, { domain, doNotContact: false })
  assert.equal(await fill(), true)
  // Emptied by the person is their decision too.
  await changeProspect(db, { domain, draft: '' })
  assert.equal(await fill(), false)
})

void test('a clinic has a company of its own, unless a tracked one has its website', async (t) => {
  const db = await workspace(t)
  await addProspects(db, { clinics: [fullClinic, trackedClinic] })
  const zorblatt = companyIdFor('Zorblatt Tools')
  const companies = db.selectFrom('jobApplierCompanies').selectAll()
  const count = (await companies.execute()).length
  // The same name does not make it the same company.
  const own = await linkCompany(db, 'zorblatt-clinic.example')
  assert.notEqual(own, zorblatt)
  assert.equal(await linkCompany(db, 'zorblatt-clinic.example'), own)
  await db
    .updateTable('jobApplierCompanies')
    .set({ website: 'https://longevity.example' })
    .where('companyId', '=', zorblatt)
    .execute()
  assert.equal(await linkCompany(db, domain), zorblatt)
  assert.equal((await companies.execute()).length, count + 1)
  const row = await companies.where('companyId', '=', own).executeTakeFirstOrThrow()
  assert.deepEqual([row.website, lookupOf(row)], ['https://zorblatt-clinic.example/', 'none'])

  // A company that only a clinic has is no employer, so it does not make the clinic a known one.
  const [clinic] = await readProspects(db, 'zorblatt-clinic.example')
  assert.deepEqual([clinic.companyId, clinic.known?.company], [own, 'Zorblatt Tools'])
  await db.updateTable('jobApplierHealthProspects').set({ name: 'Renamed' }).execute()
  assert.equal((await readProspects(db, 'zorblatt-clinic.example'))[0].known, null)

  // It goes with its clinic, and a tracked one stays.
  await deleteProspect(db, 'zorblatt-clinic.example')
  await deleteProspect(db, domain)
  assert.equal((await companies.execute()).length, count)
  const facts = { companyId: own, idempotencyKey: own, facts: {}, available: true }
  assert.deepEqual(await saveResearch(db, facts), { saved: false })
})

/** The app with an assistant that answers each question by its kind and the clinic it is about. */
async function search(t: TestContext, reply: (about: string, site: string) => object) {
  const host = await localApp(t, { assistant: 'process.exit(0)' })
  const queue = taskQueue(host.db)
  const asked: string[] = []
  const prompts: string[] = []
  setProviderForTests({
    id: 'stand-in',
    ...storedTask(queue, 'stand-in', {} as never),
    status: () => Promise.reject(new Error('Not asked')),
    async start({ prompt, taskId, runId, deadlineMs, capability: kind, browser }) {
      const { website = '' } = JSON.parse(prompt.split('Data: ').at(-1)!)
      const about =
        kind === 'text'
          ? 'draft'
          : /signed-in LinkedIn/.test(prompt)
            ? 'linkedin'
            : website
              ? 'website'
              : 'list'
      asked.push([about, website && new URL(website).hostname].filter(Boolean).join(' '))
      prompts.push(prompt)
      const task = { taskId, runId, deadlineMs, kind, browser, provider: 'stand-in' }
      await queue.store(task, Date.now(), { answer: JSON.stringify(reply(about, website)) })
    },
  })
  t.after(() => setProviderForTests(null))
  await host.start()
  const read = async () => (await host.post('/health-outreach/search/read', {})).run as ClinicSearch
  return {
    ...host,
    asked,
    prompts,
    begin: (body = {}) => host.post('/health-outreach/search/start', { ...clinicSearch, ...body }),
    async ended() {
      // Asks for the state alone: reading the whole search at every look would slow it down.
      await until('the end of the search', async () => {
        const runs = host.db.selectFrom('workflowRuns').select('workflowRunId')
        return !(await runs.where('status', 'in', ['running', 'suspended']).execute()).length
      })
      return read()
    },
    news: () =>
      host.db
        .selectFrom('jobApplierEvents')
        .selectAll()
        .where('kind', '=', 'findClinics')
        .execute(),
  }
}
const site = (name: string, glp1 = false) => ({ name, website: `https://${name}.example`, glp1 })

void test('a search checks facts, stops LinkedIn at a limit and goes on after a crash', async (t) => {
  let browser = true
  const listed = [site('one', true), site('two'), site('three'), site('four'), site('five')]
  const directory = 'https://www.linkedin.com/in/synthetic-directory'
  const more = [site('skin', true), { name: 'Directory', website: directory, glp1: true }]
  const host = await search(t, (about, website) => {
    if (!browser) return { blocked: 'browser' }
    if (about === 'list') return { clinics: [...more, ...listed] }
    if (about === 'linkedin') return { blocked: 'review' }
    if (about === 'draft') return { message: 'Hello. Read https://elsewhere.example first.' }
    const found = readWebsite(website)
    if (website.includes('two')) return { ...found, fits: 'other_city' }
    if (website.includes('three')) return { blocked: 'review' }
    if (!website.includes('one')) return found
    // Another website cannot prove what this clinic does, or who works there.
    const glp1 = { ...found.glp1, url: 'https://elsewhere.example/one' }
    const person = { name: 'Noor Invented', source: 'https://elsewhere.example/team' }
    return { ...found, glp1, people: [person] }
  })
  await addProspects(host.db, { clinics: [likelyClinic] })
  await changeProspect(host.db, { domain: 'skin.example', notes: 'Mine' })
  const [mine] = await readProspects(host.db, 'skin.example')
  // It dies once the first clinic is saved, before Pikku knows it, and then for good.
  const died = host.dieAt('saveCheckedClinic', 'after')
  const { run: first } = await host.begin()
  await died
  await host.lapse()
  await host.db
    .updateTable('workflowRuns')
    .set({ status: 'failed' })
    .where('workflowRunId', '=', first.runId)
    .execute()
  await host.start()
  await host.launched()
  const run = await host.ended()
  assert.notEqual(run.runId, first.runId)
  assert.deepEqual([run.state, run.stop, run.linkedin], ['done', null, 'limit'])
  assert.deepEqual(run.skipped, [
    { name: 'two', reason: 'other_city' },
    { name: 'three', reason: 'unreadable' },
  ])
  // The results and each website are read once, and LinkedIn not again after its limit.
  assert.deepEqual(host.asked, [
    ...['list', 'website one.example', 'website two.example', 'website three.example'],
    ...['website four.example', 'linkedin four.example', 'draft'],
    ...['website five.example', 'draft'],
  ])
  const [one] = await readProspects(host.db, 'one.example')
  assert.deepEqual([one.glp1.status, one.glp1.url, one.people], ['likely', null, []])
  const all = await readProspects(host.db)
  assert.deepEqual(
    all.find((each) => each.domain === 'skin.example'),
    mine,
  )
  // An address that the person never gave stays out of a draft.
  assert.deepEqual(
    all.map(({ draft }) => draft),
    ['', '', '', ''],
  )
  // The person's pitch goes only to the task that writes.
  assert.equal(host.prompts.filter((each) => each.includes(clinicSearch.pitch)).length, 2)
  const tasks = await host.db.selectFrom('jobApplierAssistantTasks').select('answer').execute()
  assert.ok(tasks.every(({ answer }) => answer === null))
  await host.schedule('recoverClinicSearch')
  assert.equal((await host.ended()).runId, run.runId)

  // Without a browser nothing more is asked, and the person is told.
  browser = false
  await host.begin({ kinds: ['medspa', 'weightloss'] })
  const stopped = await host.ended()
  assert.deepEqual([stopped.state, stopped.stop], ['needs_person', 'browser'])
  assert.equal(host.asked.length, 10)
  const [, news, ...others] = await host.news()
  assert.match(news.summary, /No browser could be used/)
  assert.equal(others.length, 0)
})
