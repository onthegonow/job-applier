import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { z } from 'zod'
import { resume } from '../../src/job-applier/drafts.js'
import type {
  ForkResumeOutput,
  ImportResumesOutput,
  MergePreview,
  ResumeNode,
  ResumeTree,
} from '../../src/job-applier/resume-tree.schemas.js'
import {
  exportPdf,
  letterPdf,
  mergeChanges,
  treeParent,
} from '../../src/job-applier/resume-tree.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { assistantServer } from '../providers/assistant-server.test.js'

type Node = z.infer<typeof ResumeNode>
type Preview = z.infer<typeof MergePreview>
type Fork = z.infer<typeof ForkResumeOutput>

const put = (path: string, data: unknown) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
  return path
}
const page = (count: number) =>
  `<style>@page{size:letter}</style><main>${Array.from({ length: count }, (_, i) => `<li><span data-field="t${i + 1}"></span></li>`).join('')}</main>`

async function setup(t: TestContext) {
  const server = await assistantServer()
  t.after(server.close)
  const { root, access, db, content } = server
  const home = join(root, 'home')
  setMachineForTests({ env: {}, home, exists: () => false })
  t.after(() => setMachineForTests(null))
  put(join(root, 'outputs/opportunity-scout/jobs.json'), {
    41: { company: 'Acme', title: 'Baker', review: { location: 'Berlin, Germany' }, versions: [] },
    42: { company: 'Beta/Co', title: 'Cook', review: { market: 'US remote' }, versions: [] },
  })
  const call = async (name: string, input: unknown = {}) => {
    const response = await fetch(access.url + '/assistant/tools/call', {
      method: 'POST',
      headers: { Origin: new URL(access.url).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, input }),
    })
    return (await response.json()) as { result?: unknown; message?: string }
  }
  const tool = async <T>(name: string, input?: unknown) => {
    const { result, message } = await call(name, input)
    assert.ok(result, message ?? name)
    return result as T
  }
  const refused = async (name: string, input: unknown, why: RegExp) =>
    assert.match((await call(name, input)).message ?? 'accepted', why)
  const tree = async () => (await tool<z.infer<typeof ResumeTree>>('listResumes')).resumes
  const by = async (name: string) => {
    const node = (await tree()).find((each) => each.name === name)
    assert.ok(node, name)
    return node
  }

  // Made elsewhere, with names and text that belong to nobody.
  const made = join(root, 'elsewhere')
  const entry = (
    name: string,
    parent: string | null,
    job_id: string | null,
    fields: Record<string, string>,
    more = {},
  ) => {
    const folder = join(made, name.replace(/\W+/g, '-'))
    return {
      ...{ name, parent, job_id, headline: 'Synthetic', description: '', pdf_snapshot: null },
      draft: put(join(folder, 'draft.json'), fields),
      template: put(join(folder, 'template.html'), page(Object.keys(fields).length)),
      placeholder: false,
      ...more,
    }
  }
  const text = { t1: 'Sam Example', t2: 'Bakes', t3: 'Cooks' }
  const pdf = put(join(made, 'Sam-Example-EU.pdf'), '%PDF-1.4 synthetic')
  const handoff = {
    // A fork can be listed before its parent.
    editable: [
      entry('Acme', 'EU – Pastry', '41', { ...text, t2: 'Bakes bread', t3: 'Cooks for Acme' }),
      entry('EU – Pastry', 'EU main', null, { ...text, t2: 'Bakes cakes' }),
      entry('EU main', null, null, text, { pdf_snapshot: pdf }),
      entry('US main', null, null, text),
    ],
    snapshot_only: [{ job_id: '40', name: 'Old one', pdf, html: '/absent.html' }],
  }
  const path = put(join(made, 'handoff.json'), handoff)
  const load = () => tool<z.infer<typeof ImportResumesOutput>>('importResumes', { path })
  return { root, home, db, content, tool, refused, tree, by, load, handoff, pdf, text }
}

void test('a handoff is imported once, and the editor opens what it can', async (t) => {
  const { root, home, tool, refused, tree, by, load, handoff, pdf, text } = await setup(t)
  assert.deepEqual((await load()).added.sort(), [
    'Acme',
    'EU main',
    'EU – Pastry',
    'Old one',
    'US main',
  ])
  const [us, eu, role, job, old] = await Promise.all(
    ['US main', 'EU main', 'EU – Pastry', 'Acme', 'Old one'].map(by),
  )
  assert.deepEqual(
    [us, eu, role, job, old].map((each) => [each.label, each.parent, each.jobId, each.editable]),
    [
      ['main', null, null, true],
      ['main', null, null, true],
      ['role', eu.id, null, true],
      ['opportunity', role.id, '41', true],
      ['opportunity', eu.id, '40', false],
    ],
  )
  assert.equal(us.isDefault, true)
  assert.equal((await resume('eu', undefined, root)).fields.t2, 'Bakes')
  assert.equal((await resume('eu', undefined, root, '41')).fields.t2, 'Bakes bread')

  // The person's folder holds the PDFs and nothing else.
  const base = join(home, 'Documents/Job Applier/Résumés')
  assert.equal(eu.exportFolder, join(base, 'Mains/EU main'))
  assert.equal(role.exportFolder, join(base, 'Roles/EU – Pastry'))
  assert.equal(job.exportFolder, join(base, 'Opportunities/Acme – Baker (41)'))
  assert.deepEqual(
    [eu, us, old].map((each) => each.pdf.exists),
    [true, false, true],
  )
  assert.equal(existsSync(role.exportFolder), false)

  // Again: nothing is added, a changed text stays, and the originals are as they were.
  await resume('eu', { t2: ['Bakes', 'Bakes daily'] }, root)
  const again = await load()
  assert.deepEqual(again.added, [])
  assert.deepEqual(
    again.kept.filter((each) => each.differs).map((each) => each.name),
    ['EU main'],
  )
  assert.equal((await tree()).length, 5)
  assert.deepEqual(JSON.parse(readFileSync(handoff.editable[2].draft, 'utf8')), text)
  assert.ok(existsSync(pdf))
  const orphan = { ...handoff, editable: [{ ...handoff.editable[0], parent: 'Nobody' }] }
  const bad = put(join(root, 'elsewhere/bad.json'), orphan)
  await refused('importResumes', { path: bad }, /not listed/)
  // With a résumé in the tree, setup does not ask for one.
  assert.equal((await tool<{ next: string }>('readOnboarding')).next, 'assistant')
})

void test('forks follow the person, and wording goes up only as it was shown', async (t) => {
  const { root, db, content, tool, refused, tree, by, load } = await setup(t)
  await refused('forkResume', { name: 'Early' }, /no main résumé/)
  await load()
  const [us, eu, role] = await Promise.all(['US main', 'EU main', 'EU – Pastry'].map(by))

  // Without a parent, the job's place picks the main. A repeated call finds the same fork.
  const first = await tool<Fork>('forkResume', { jobId: '42' })
  assert.deepEqual(
    [first.created, first.resume.parent, first.resume.name, first.resume.inEditor],
    [true, us.id, 'US – Beta/Co – Cook', true],
  )
  assert.match(first.resume.exportFolder, /Opportunities\/Beta-Co – Cook \(42\)$/)
  const second = await tool<Fork>('forkResume', { jobId: '42' })
  assert.deepEqual([second.created, second.resume.id], [false, first.resume.id])
  await refused('forkResume', { jobId: '43' }, /No such job/)

  // Any résumé can be forked, labelled and moved. Only a loop and a main with a parent are refused.
  const { resume: deep } = await tool<Fork>('forkResume', {
    parent: (await by('Acme')).id,
    name: 'Bread',
    label: 'Experiment',
  })
  assert.deepEqual([deep.label, deep.editable, deep.inEditor], ['experiment', true, false])
  await refused('updateResume', { resume: role.id, parent: deep.id }, /own fork/)
  await refused('updateResume', { resume: deep.id, label: 'main', parent: eu.id }, /no parent/)
  await tool('updateResume', { resume: deep.id, parent: role.id, name: 'Loaves' })
  const main = await tool<Node>('setMainResume', { resume: deep.id, isDefault: true })
  assert.deepEqual([main.label, main.parent, main.isDefault], ['main', null, true])
  assert.equal((await tree()).filter((each) => each.isDefault).length, 1)
  const place = join(root, 'home/Elsewhere')
  const moved = await tool<Node>('updateResume', { resume: eu.id, exportFolder: '~/Elsewhere' })
  assert.deepEqual([moved.exportFolder, moved.pdf.exists, eu.pdf.exists], [place, true, true])
  await refused('forkResume', { name: 'Other', exportFolder: place }, /already holds/)

  // A job's résumé is generated from the fork's own parent.
  const job = await by('Acme')
  const parent = await treeParent({ kysely: db, content }, '41', 'eu')
  assert.equal(parent?.fields.t2, 'Bakes cakes')

  // Only the chosen line goes up, once.
  const shown = await tool<Preview>('previewResumeMerge', { resume: job.id })
  assert.deepEqual([shown.into.id, shown.changes.length, shown.problem], [role.id, 2, null])
  const chosen = { resume: job.id, only: ['t2'] }
  const { changes, preview } = await tool<Preview>('previewResumeMerge', chosen)
  assert.deepEqual(changes, [{ field: 't2', before: 'Bakes cakes', after: 'Bakes bread' }])
  const merge = { ...chosen, preview, approved: true }
  await refused('mergeResumeUp', { ...merge, only: undefined }, /not what the person saw/)
  await refused('mergeResumeUp', { ...merge, approved: false }, /./)
  assert.equal((await tool<{ merged: number }>('mergeResumeUp', merge)).merged, 1)
  await refused('mergeResumeUp', merge, /merged already/)
  const after = await treeParent({ kysely: db, content }, '41', 'eu')
  assert.deepEqual([after?.fields.t2, after?.fields.t3], ['Bakes bread', 'Cooks'])

  // Further up, into a résumé that the editor keeps. The other main stays as it is.
  const up = { resume: job.id, into: eu.id, only: ['t2'] }
  const higher = await tool<Preview>('previewResumeMerge', up)
  await tool('mergeResumeUp', { ...up, preview: higher.preview, approved: true })
  assert.equal((await resume('eu', undefined, root)).fields.t2, 'Bakes bread')
  assert.equal((await resume('us', undefined, root)).fields.t2, 'Bakes')
  const events = await db.selectFrom('jobApplierResumeEvents').select('kind').execute()
  assert.equal(events.filter((each) => each.kind === 'merge').length, 2)

  // Unresolved prompts stay in the fork.
  await resume('us', { t3: ['Cooks', 'Cooks for [[how many]]'] }, root, '42')
  assert.equal((await by(first.resume.name)).placeholder, true)
  const open = await tool<Preview>('previewResumeMerge', { resume: first.resume.id })
  assert.match(open.problem ?? '', /placeholders/)
  const attempt = { resume: first.resume.id, preview: open.preview, approved: true }
  await refused('mergeResumeUp', attempt, /placeholders/)

  // The letter goes beside the résumé. A text that is gone is reported and breaks nothing.
  await exportPdf(db, '41', 'EU', eu.pdf.path, letterPdf)
  assert.equal((await by('Acme')).letterPdf?.exists, true)
  rmSync(join(root, 'local/applications/41'), { recursive: true })
  assert.equal((await by('Acme')).editable, false)
})

void test('résumés with other slots are lined up by the text they share', () => {
  const draft = (count: number, ...lines: string[]) => ({
    template: page(count),
    raw: '',
    fields: Object.fromEntries(lines.map((line, i) => [`t${i + 1}`, line])),
  })
  const { changes, unplaced } = mergeChanges(
    draft(5, 'Name', 'New summary', 'Work', 'Extra', 'End'),
    draft(4, 'Name', 'Summary', 'Work', 'End'),
  )
  assert.deepEqual(changes, [{ field: 't2', before: 'Summary', after: 'New summary' }])
  assert.deepEqual(unplaced, ['Extra'])
})
