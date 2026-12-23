import { load } from 'cheerio'
import { editorSnapshot, resume as updateResume } from './drafts.js'
import { join } from 'node:path'
import { type z } from 'zod'
import {
  applicationFolder,
  jobApplierPaths,
  loadJob,
  archivePath,
  readPrivate,
  lockedApplication,
  digest,
  readJson,
  writeJson,
  type JobApplierPaths,
} from './storage.js'
import { letterInputs, readDraft } from './letters.js'
import { readReview, matches } from './assessment.js'
import type { Evidence } from './document-context.js'
import {
  type DocumentKey,
  type Proposal,
  Outline,
  OutlineView,
  type OutlineKey,
  type OutlineSave,
  type GenerationKey,
  DocumentContext,
} from './outline.schemas.js'

type Sections = z.infer<typeof Outline>
const standard: Sections = [
  {
    key: 'opening',
    instruction:
      'Open with the work I already do that matters most here. Give my years of experience and show one concrete result in one or two short sentences.',
  },
  {
    key: 'primary',
    instruction:
      'Demonstrate the highest priority requirement with a specific example of what I did and what changed.',
  },
  {
    key: 'secondary',
    instruction:
      'Prove the second priority. Combine it with the first example if one accomplishment demonstrates both.',
  },
  {
    key: 'distinct',
    instruction:
      'Use one distinctive accomplishment to address other important qualifications. Omit it if redundant.',
  },
  {
    key: 'closing',
    instruction:
      'Connect one real product challenge at this company to the work I want to do next. Keep it brief.',
  },
]
const defaultsPath = (paths: JobApplierPaths) => join(paths.local, 'letter-outline.json')
const jobPath = (id: string, paths: JobApplierPaths) =>
  join(applicationFolder(id, paths), 'outline.json')
export const runPath = (
  { id, document, region }: z.infer<typeof DocumentKey>,
  paths = jobApplierPaths(),
) => join(applicationFolder(id, paths), document + '-' + region + '-run.json')
const hash = (data: unknown) => digest(JSON.stringify(data))

export function settings(id: string, paths = jobApplierPaths()) {
  const defaults = Outline.parse(readJson(defaultsPath(paths), standard))
  const local = Outline.nullable().parse(readJson(jobPath(id, paths), null))
  return {
    defaults,
    custom: !!local,
    sections: local ?? defaults,
    revision: hash([defaults, local]),
  }
}
export async function saveOutline(input: z.infer<typeof OutlineSave>, paths = jobApplierPaths()) {
  loadJob(input.id, paths)
  const { id, sections, scope } = input
  if (sections[0]?.key !== 'opening' || new Set(sections.map((s) => s.key)).size !== 5)
    throw Error('Keep the opening first and include each section once.')
  return lockedApplication(join(paths.local, 'outline-writes'), () => {
    if (settings(id, paths).revision !== input.revision)
      throw Error('Outline changed. Refresh before editing.')
    writeJson(
      scope === 'default' ? defaultsPath(paths) : jobPath(id, paths),
      scope === 'inherit' ? null : sections,
    )
  })
}

export async function planLetter(
  input: z.infer<typeof OutlineKey>,
  { companyInfo, requirements, sourceHash, notes, answers }: Evidence,
  paths = jobApplierPaths(),
) {
  const { id, region } = input
  const job = loadJob(id, paths)
  const existing = readDraft(id, paths).current
  const { draft, resume, profileFacts, brief, description } = letterInputs(
    id,
    job,
    region,
    paths,
    !!(existing?.edited || existing?.text.trim()),
  )
  const config = settings(id, paths)
  const { review, citations } = readReview(
    { jobId: id, document: region === 'EU' ? 'eu' : 'us' },
    paths,
  )
  const lines = resume
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 18)
  const years = resume.match(/\b(\d{1,2})\+?\s+years?\b/i)?.[1] ?? ''
  const sections = config.sections.map((section) => {
    const indexes = { opening: [0], primary: [0], secondary: [1], distinct: [2, 3], closing: [] }[
      section.key
    ]
    const targets = indexes.flatMap((i) => (requirements[i] ? [requirements[i]] : []))
    const evidence = new Set<string>()
    if (section.key === 'opening') {
      const summary = lines.find((l) => /\d+\+? years/i.test(l))
      if (summary) evidence.add(summary)
    }
    for (const note of notes) {
      if (note.kind === 'dictation' && indexes.some((i) => note.requirements.includes(i + 1)))
        evidence.add(note.body)
    }
    for (const r of targets) {
      const criterion = {
        text: r.text,
        quote: r.quote,
        group: r.importance === 'preferred' ? ('preferred' as const) : ('core' as const),
      }
      const index = review?.criteria.findIndex((c) => matches(c, criterion)) ?? -1
      for (const q of [
        ...citations.filter((c) => matches(c.criterion, criterion)).map((c) => c.quote),
        ...(review?.findings[index]?.quotes ?? []),
      ])
        if (resume.includes(q)) evidence.add(q)
      const words = new Set(r.text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])
      const ranked = lines
        .map((line) => ({
          line,
          score: [...words].filter((w) => line.toLowerCase().includes(w)).length,
        }))
        .sort((a, b) => b.score - a.score)
      if (ranked[0]?.score >= 2) evidence.add(ranked[0].line)
    }
    if (section.key === 'closing' && companyInfo) evidence.add(companyInfo)
    return { ...section, criteria: targets.map((r) => r.text), evidence: [...evidence].slice(0, 3) }
  })
  const facts = {
    editable: [],
    lines: [],
    source: draft.source,
    company: job.company,
    title: job.title,
    name: draft.contact.name,
    resume,
    profileFacts: [...profileFacts, ...answers],
    voiceReference: readJson<{ text?: string }>(join(paths.local, 'letter-voice.json'), {}).text,
    description,
    requirements,
    companyInfo,
    sections,
    years,
    sourceHash,
    notes: JSON.stringify({ brief, notes }),
  }
  const contextHash = hash(facts)
  const view = OutlineView.parse({
    id,
    region,
    ...config,
    sections,
    contextHash,
    runId: readJson(runPath({ id, region, document: 'letter' }, paths), null),
  })
  return { view, facts }
}
export function lockedPlan(
  plan: Awaited<ReturnType<typeof planLetter>>,
  input: z.infer<typeof GenerationKey>,
) {
  if (plan.view.contextHash !== input.contextHash)
    throw Error('The posting, outline, priorities or evidence changed. Refresh before drafting.')
  if (!plan.facts.requirements.length || input.document !== 'letter')
    throw Error('Review the extracted requirements first.')
  if (!plan.facts.years) throw Error('Confirm the years of experience in the résumé summary first.')
  return DocumentContext.parse({ ...input, ...plan.facts })
}

export async function planResume(
  input: z.infer<typeof OutlineKey>,
  { companyInfo, requirements, sourceHash, notes, answers }: Evidence,
  paths = jobApplierPaths(),
) {
  const { id, region } = input
  const job = loadJob(id, paths)
  const keyRegion = region === 'EU' ? 'eu' : 'us'
  const current = editorSnapshot(keyRegion, paths.root, id)
  const { raw, template, fields } = editorSnapshot(keyRegion, paths.root)
  const $ = load(template)
  const editable = $('.page > p [data-field],article li [data-field]')
    .toArray()
    .flatMap((node) => {
      const field = $(node).attr('data-field')
      return field && fields[field]?.trim() ? [{ field, text: fields[field] }] : []
    })
  const lines = $('.page [data-field]')
    .toArray()
    .filter((node) => !$(node).closest('header').length)
    .map((node) => $(node).attr('data-field')!)
    .filter((key) => !!fields[key])
  const resume = lines.map((key) => fields[key].replace(/\s+/gu, ' ').trim()).join('\n')
  const description = load(readPrivate(archivePath(id, job, paths)).toString('utf8'))('article')
    .text()
    .replace(/\s+/g, ' ')
    .trim()
  const version = digest(current.raw)
  const facts = {
    company: job.company,
    title: job.title,
    source: digest(template + raw),
    resume,
    editable,
    lines,
    description,
    requirements,
    companyInfo,
    name: '',
    profileFacts: answers,
    sections: [],
    sourceHash,
    notes: JSON.stringify({ notes }),
    years: '',
  }
  const contextHash = hash(facts)
  const key = { id, region, document: 'resume' as const }
  const view = {
    id,
    region,
    branched: current.branched,
    version,
    contextHash,
    runId: readJson<string | null>(runPath(key, paths), null),
  }
  return { view, snapshot: DocumentContext.parse({ ...facts, ...key, contextHash, version }) }
}
export async function adoptResume(
  plan: Awaited<ReturnType<typeof planResume>>,
  proposal: z.infer<typeof Proposal>,
  paths = jobApplierPaths(),
) {
  const { id, region, version, contextHash, editable } = plan.snapshot
  if (
    proposal.document !== 'resume' ||
    !proposal.eligible ||
    proposal.id !== id ||
    proposal.region !== region ||
    proposal.version !== version ||
    proposal.contextHash !== contextHash
  )
    throw Error('Check the current résumé and priorities before applying edits.')
  const changes = Object.fromEntries(
    proposal.changes.map(({ field, text }) => {
      const original = editable.find((item) => item.field === field)
      if (!original) throw Error('Unknown résumé bullet.')
      return [field, [original.text, text]]
    }),
  )
  const selectedRegion = region === 'EU' ? 'eu' : 'us'
  const saved = await updateResume(
    selectedRegion,
    changes,
    paths.root,
    id,
    version,
    plan.snapshot.source,
  )
  await lockedApplication(applicationFolder(id, paths), () => {
    if (digest(editorSnapshot(selectedRegion, paths.root, id).raw) !== saved.version) return
    const criteria = plan.snapshot.requirements.map((r) => ({
      text: r.text,
      quote: r.quote,
      group: r.importance === 'preferred' ? 'preferred' : 'core',
    }))
    if (criteria.length)
      writeJson(join(applicationFolder(id, paths), 'assessment-' + selectedRegion + '.json'), {
        jobId: id,
        document: selectedRegion,
        text: proposal.text,
        criteria,
        findings: proposal.validation.findings,
        pending: false,
        revision: saved.version,
        bodyOnly: true,
      })
  })
  return saved
}
