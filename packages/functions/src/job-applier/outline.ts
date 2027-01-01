import { ConflictError } from '#pikku/error'
import { postingSnapshot } from './requirements.js'
import { load } from 'cheerio'
import {
  editorSnapshot,
  madeByApp,
  parentSnapshot,
  resume as savedResume,
  withBullets,
  type Draft,
} from './drafts.js'
import { join } from 'node:path'
import { type z } from 'zod'
import {
  applicationFolder,
  jobApplierPaths,
  loadJob,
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
  type BaseLetter,
  type DocumentKey,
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
      'Connect one real challenge at this company to the work I want to do next. Keep it brief.',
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
      throw new ConflictError('Outline changed. Refresh before editing.')
    writeJson(
      scope === 'default' ? defaultsPath(paths) : jobPath(id, paths),
      scope === 'inherit' ? null : sections,
    )
  })
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/**
 * The names in a requirement, such as a certificate or a language, that the résumé writes the same
 * way. Common words are left out, also the one that begins a sentence with a capital.
 */
function namesIn(requirement: string, resume: string) {
  const found = [...requirement.matchAll(/(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}+#]+/gu)]
  return [...new Set(found.map(([name]) => name))]
    .filter((name) => /^[\p{Lu}\p{N}+#]{2,}$/u.test(name) || !wordIn(name.toLowerCase(), resume))
    .filter((name) => wordIn(name, resume))
}
const wordIn = (word: string, text: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escaped(word)}(?![\\p{L}\\p{N}])`, 'u').test(text)

export async function planLetter(
  input: z.infer<typeof OutlineKey>,
  {
    companyInfo,
    postedFor,
    requirements,
    sourceHash,
    notes,
    answers,
    base,
  }: Evidence & { base?: z.infer<typeof BaseLetter> },
  paths = jobApplierPaths(),
) {
  const { id, region } = input
  const job = loadJob(id, paths)
  const { version } = readDraft(id, paths)
  const { draft, resume, profileFacts, brief, description } = letterInputs(id, job, region, paths)
  const config = settings(id, paths)
  const { review, citations } = readReview(
    { jobId: id, document: region === 'EU' ? 'eu' : 'us' },
    paths,
  )
  const every = resume
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const lines = every.filter((l) => l.length > 18)
  const summary = lines.find((l) => /\d+\+? years/i.test(l))
  const years = resume.match(/\b(\d{1,2})\+?\s+years?\b/i)?.[1] ?? ''
  const sections = config.sections.map((section) => {
    const indexes = { opening: [0], primary: [0], secondary: [1], distinct: [2, 3], closing: [] }[
      section.key
    ]
    const targets = indexes.flatMap((i) => (requirements[i] ? [requirements[i]] : []))
    const evidence = new Set<string>()
    if (section.key === 'opening' && summary) evidence.add(summary)
    for (const note of notes) {
      if (note.kind === 'dictation' && indexes.some((i) => note.requirements.includes(i + 1)))
        evidence.add(note.body)
    }
    const proofs = targets.flatMap((r) => {
      const proof = new Set<string>()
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
        if (resume.includes(q)) proof.add(q)
      // Without a plural's ending, so that `committees` finds `committee`.
      const words = new Set(
        r.text
          .toLowerCase()
          .match(/[a-z0-9]{4,}/g)
          ?.map((w) => (w.length > 4 ? w.replace(/s$/, '') : w)),
      )
      const ranked = lines
        .map((line) => ({
          line,
          score: [...words].filter((w) => line.toLowerCase().includes(w)).length,
        }))
        .filter(({ score }) => score >= 2)
        // The summary touches on everything. A line about the work itself proves more.
        .sort(
          (a, b) => Number(a.line === summary) - Number(b.line === summary) || b.score - a.score,
        )
      for (const { line } of ranked.slice(0, 2)) proof.add(line)
      // One name proves what takes two common words. It often stands on a short line of its own.
      let names = namesIn(r.text, resume)
      while (names.length) {
        const [named] = every
          .map((line) => ({ line, score: names.filter((name) => wordIn(name, line)).length }))
          .sort((a, b) => b.score - a.score)
        if (!named?.score) break
        proof.add(named.line)
        names = names.filter((name) => !wordIn(name, named.line))
      }
      return [...proof].slice(0, 4)
    })
    if (section.key === 'closing' && companyInfo) evidence.add(companyInfo)
    return {
      ...section,
      criteria: targets.map((r) => r.text),
      evidence: [...new Set([...[...evidence].slice(0, 3), ...proofs])],
    }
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
    // A letter that adapts an earlier one has its voice already, and its order. Only an outline for
    // this very job still counts.
    voiceReference: base
      ? undefined
      : readJson<{ text?: string }>(join(paths.local, 'letter-voice.json'), {}).text,
    description,
    requirements,
    companyInfo,
    ...(postedFor && { postedFor }),
    sections: base && !config.custom ? [] : sections,
    ...(base && { baseLetter: base }),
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
    version,
    contextHash,
    basedOn: base?.from,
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
  if (input.document !== 'letter') throw Error('This plan is for a letter.')
  return DocumentContext.parse({ ...input, ...plan.facts })
}

/** Whether a job's own copy differs from its parent. One that says the same holds nothing to lose. */
export const tailored = (
  copy: Pick<ReturnType<typeof editorSnapshot>, 'branched' | 'raw' | 'template'>,
  parent: Pick<ReturnType<typeof parentSnapshot>, 'raw' | 'template'>,
) => copy.branched && (copy.raw !== parent.raw || copy.template !== parent.template)

/** Every line of a résumé in the order of its page. */
export function resumeLines({
  template,
  fields,
}: {
  template: string
  fields: Record<string, string>
}) {
  const $ = load(withBullets(template, fields))
  const lines = $('.page [data-field]')
    .toArray()
    .map((node) => $(node).attr('data-field')!)
    .filter((key) => !!fields[key]?.trim())
  const text = lines.map((key) => fields[key].replace(/\s+/gu, ' ').trim()).join('\n')
  return { lines, text }
}

export async function planResume(
  input: z.infer<typeof OutlineKey>,
  {
    companyInfo,
    postedFor,
    requirements,
    sourceHash,
    notes,
    answers,
    maxPages,
  }: Evidence & { maxPages?: number | null },
  paths = jobApplierPaths(),
  given?: Draft | null,
) {
  const { id, region } = input
  const job = loadJob(id, paths)
  const keyRegion = region === 'EU' ? 'eu' : 'us'
  // The job's own copy with all the person changed in it, or the parent when there is no copy.
  const { raw, template, fields } = editorSnapshot(keyRegion, paths.root, id)
  const $ = load(withBullets(template, fields))
  const headlineField = $('.page .headline [data-field]').first().attr('data-field')
  const editable = $('.page .headline [data-field],.page > p [data-field],article li [data-field]')
    .toArray()
    .flatMap((node) => {
      const field = $(node).attr('data-field')
      return field && fields[field]?.trim() ? [{ field, text: fields[field] }] : []
    })
  const { lines, text: resume } = resumeLines({ template, fields })
  const posting = postingSnapshot(id, paths)
  if (posting.sourceHash !== sourceHash)
    throw Error('The posting changed. Refresh its requirements.')
  const description = posting.text
  const version = digest(raw)
  const facts = {
    company: job.company,
    title: job.title,
    source: digest(template + raw),
    resume,
    headlineField,
    editable,
    lines,
    description,
    requirements,
    companyInfo,
    ...(postedFor && { postedFor }),
    name: '',
    profileFacts: answers,
    sections: [],
    sourceHash,
    notes: JSON.stringify({ notes }),
    years: '',
    ...(maxPages && madeByApp(template) && { maxPages }),
  }
  const contextHash = hash(facts)
  const key = { id, region, document: 'resume' as const }
  const view = {
    id,
    region,
    version,
    contextHash,
    runId: readJson<string | null>(runPath(key, paths), null),
  }
  // What the person decided on: the suggestions they answered, and the lines that differ from the parent.
  const { resolved } = await savedResume(keyRegion, undefined, paths.root, id)
  const parent = given ?? parentSnapshot(keyRegion, paths.root, id)
  const settled = editable
    .filter(
      ({ field, text }) =>
        Object.hasOwn(resolved, field) ||
        (parent.template === template && parent.fields[field] !== text),
    )
    .map(({ field }) => field)
  return {
    view,
    snapshot: DocumentContext.parse({
      ...{ ...facts, ...key, contextHash, version },
      // A résumé set up by hand keeps its own one-page rule.
      ...(!madeByApp(template) && { maxPages: 1 }),
      ...(settled.length && { settled }),
    }),
  }
}
