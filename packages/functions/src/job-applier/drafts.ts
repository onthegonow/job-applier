import { join, relative, resolve } from 'node:path'
import { load } from 'cheerio'
import { UnprocessableContentError } from '#pikku/error'
import {
  applicationFolder,
  defaultRegion,
  loadJob,
  pathExists,
  readPrivate,
  jobApplierPaths,
  digest,
  listFolder,
  realPath,
  writePrivate,
  readJson,
  lockedApplication,
  movePrivate,
  writeJson,
  type JobApplierPaths,
  type JobRecord,
} from './storage.js'

type Region = 'eu' | 'us' | 'eu-enterprise'
type Fields = Record<string, string>
type Changes = Record<string, string[]>
type DraftName = 'posting' | Region | 'us-main' | 'eu-main'
type Pair = { left: DraftName; right: DraftName; mode: 'both' | 'left' | 'right' }
const base = (root: string) => resolve(root, 'local/cv-editor')
const read = (path: string) => readPrivate(path).toString('utf8')
const regions = ['us', 'eu'] as const
type Paper = (typeof regions)[number]
const otherThan = (region: Paper): Paper => (region === 'us' ? 'eu' : 'us')
function ownFolder(root: string, region: Region) {
  const dir = base(root)
  if (region === 'eu-enterprise') return resolve(dir, region)
  if (region === 'eu') return dir
  const current = resolve(dir, 'us-main')
  return pathExists(current) ? current : resolve(dir, 'us-v2')
}
const ownTemplate = (root: string, region: Region) =>
  resolve(ownFolder(root, region), 'template.html')
/** The only paper size in use, when the app made the main résumé and the person chose one size. */
export function soleRegion(root: string): Paper | null {
  const [region, second] = regions.filter((each) => pathExists(ownTemplate(root, each)))
  return region && !second && madeByApp(read(ownTemplate(root, region))) ? region : null
}
/** A résumé in one paper size serves every region. */
function mainFolder(root: string, region: Region) {
  if (region !== 'eu-enterprise' && !pathExists(ownTemplate(root, region)))
    return ownFolder(root, soleRegion(root) ?? region)
  return ownFolder(root, region)
}
function branchFolder(root: string, region: Region, jobId: string) {
  return resolve(applicationFolder(jobId, jobApplierPaths(root)), 'resumes', region)
}
/** A résumé's text in the editor's form. `raw` is what its version is taken from. */
export type Draft = { template: string; raw: string; fields: Fields }
const parentFile = (root: string, region: Region, jobId: string) =>
  resolve(branchFolder(root, region, jobId), 'parent.json')
export function parentRegion(region: Region, root: string, jobId: string) {
  return region === 'eu' &&
    readJson<string | null>(parentFile(root, region, jobId), null) === 'eu-enterprise'
    ? 'eu-enterprise'
    : region
}
export function enterpriseAvailable(root: string, jobId?: string) {
  return (
    (!jobId || parentRegion('eu', root, jobId) === 'eu-enterprise') &&
    pathExists(resolve(mainFolder(root, 'eu-enterprise'), 'draft.json'))
  )
}
export function parentSnapshot(region: Region, root: string, jobId: string): Draft {
  return editorSnapshot(parentRegion(region, root, jobId), root)
}
export function branches(root: string, jobId?: string) {
  if (jobId === undefined) return []
  loadJob(jobId, jobApplierPaths(root))
  return regions.filter((region) => hasCopy(root, region, jobId))
}
export const hasCopy = (root: string, region: Region, jobId: string) =>
  pathExists(resolve(branchFolder(root, region, jobId), 'draft.json'))

/** The résumé a job uses by default. With one paper size, only an earlier copy goes before it. */
export function jobRegion(
  id: string,
  job: JobRecord,
  { root }: JobApplierPaths,
  sole = soleRegion(root),
) {
  if (!sole) return defaultRegion(job)
  const other = otherThan(sole)
  const used = !hasCopy(root, sole, id) && hasCopy(root, other, id) ? other : sole
  return used === 'eu' ? 'EU' : 'US'
}

export function comparison(next?: Pair, root = jobApplierPaths().root, jobId?: string): Pair {
  const available = branches(root, jobId)
  const sole = soleRegion(root)
  const global = resolve(base(root), 'comparison.json')
  const path = jobId ? resolve(base(root), 'comparisons', jobId + '.json') : global
  const fallback: Pair = jobId
    ? {
        left: 'posting',
        right:
          jobRegion(jobId, loadJob(jobId, jobApplierPaths(root)), jobApplierPaths(root), sole) ===
          'EU'
            ? 'eu'
            : 'us',
        mode: 'right',
      }
    : sole
      ? { left: sole, right: otherThan(sole), mode: 'left' }
      : { left: 'us', right: 'eu', mode: 'both' }
  const valid = (key: DraftName) =>
    (key === 'posting' && !!jobId) ||
    (key === 'eu-enterprise' && enterpriseAvailable(root, jobId)) ||
    ((key === 'us' || key === 'eu') && (!sole || key === sole || available.includes(key))) ||
    available.some((r) => key === r + '-main')
  if (next) {
    if (next.left === next.right || !valid(next.left) || !valid(next.right))
      throw Error('Choose two different available résumés.')
    writeJson(path, next)
    return next
  }
  const old = readJson<Pair>(path, fallback)
  if (sole && !(valid(old.left) && valid(old.right))) return fallback
  const left = valid(old.left) ? old.left : old.right === 'us' ? 'eu' : 'us'
  const right = valid(old.right) && old.right !== left ? old.right : left === 'us' ? 'eu' : 'us'
  return { left, right, mode: old.mode }
}

export function editorSnapshot(region: Region, root: string, jobId?: string) {
  if (region === 'eu-enterprise' && jobId) throw Error('Open the template outside the application.')
  const main = mainFolder(root, region)
  const folder = jobId === undefined ? main : branchFolder(root, region, jobId)
  const saved = resolve(folder, 'draft.json')
  const branched = jobId !== undefined && pathExists(saved)
  const source = branched
    ? folder
    : jobId
      ? mainFolder(root, parentRegion(region, root, jobId))
      : main
  const kept = read(resolve(source, 'template.html'))
  // A job's copy follows a later change of paper size.
  const template =
    branched && region !== 'eu-enterprise' && madeByApp(kept)
      ? onPaper(kept, soleRegion(root) ?? region)
      : kept
  const raw = read(
    resolve(source, pathExists(resolve(source, 'draft.json')) ? 'draft.json' : 'start.json'),
  )
  const fields: Fields = JSON.parse(raw)
  return { folder, saved, template, raw, fields, branched }
}
export function hasEditor(region: Region, root: string) {
  return pathExists(resolve(mainFolder(root, region), 'template.html'))
}
/** How a template that the app made from the person's résumé begins. It may run to more pages. */
export const flowingPage = '<main class="page" data-flow>'
export const madeByApp = (template: string) => template.includes(flowingPage)
/** Whether a page to print may run over more than one, also after its markup was written anew. */
export const flows = (html: string) => /<[^>]*\sdata-flow[\s=>]/.test(html)
/** The pages of a PDF that the app printed itself. Both renderers write their page list as plain text. */
export const pageCount = (pdf: Buffer) =>
  pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length ?? 1
/** A page of fixed height, such as one set up by hand, that runs over as many as its text needs. */
export function flowing(html: string) {
  const $ = load(html)
  $('.page').attr('data-flow', '')
  // The sheet's own padding would leave no margin where one page ends and the next begins.
  const margins = $('style')
    .first()
    .text()
    .replace(/@page\s*\{([^}]*)\}/, '@page{$1;margin-top:.4in;margin-bottom:.4in}')
  $('style').first().text(margins)
  $('head').append(
    '<style>html,body,.page,header{height:auto!important;max-height:none!important;overflow:visible!important}.page{padding-top:0!important;padding-bottom:0!important}</style>',
  )
  return $.html()
}
export const paperOf = (region: Paper) => (region === 'eu' ? 'A4' : 'Letter')
/** The same template for the other paper size. Only for one that the app made. */
export const onPaper = (template: string, region: Paper) =>
  template.replace(/@page\{size:(?:A4|Letter)/, '@page{size:' + paperOf(region))
/** Whether this region's main résumé came from the file the person saved. */
export const hasMadeEditor = (region: Region, root: string) =>
  hasEditor(region, root) && madeByApp(read(resolve(mainFolder(root, region), 'template.html')))
/** Whether someone set résumé files up by hand. The app never replaces those. */
export const hasOwnTemplates = ({ root, local }: JobApplierPaths) =>
  (['us', 'eu'] as const).some(
    (region) => hasEditor(region, root) && !hasMadeEditor(region, root),
  ) || ['published', 'shared.json'].some((name) => pathExists(resolve(local, 'resumes', name)))
/** Letters start from a main résumé, or from the person's own checked examples. */
export const canWriteLetters = ({ root, local }: JobApplierPaths) =>
  pathExists(resolve(local, 'letter-profile.json')) ||
  regions.some((region) => hasEditor(region, root))

/** Puts an approved résumé in place of the last one, which stays in its history. */
export async function replaceMain(
  region: Region,
  next: { template: string; fields: Fields },
  root: string,
) {
  const folder = region === 'us' ? resolve(base(root), 'us-main') : ownFolder(root, region)
  const files = [
    ['template.html', next.template],
    ['draft.json', JSON.stringify(next.fields, null, 2)],
  ] as const
  await lockedApplication(folder, () => {
    const at = Date.now()
    for (const [name, text] of files) {
      const path = resolve(folder, name)
      if (pathExists(path) && read(path) !== text)
        writePrivate(resolve(folder, 'history', at + '-replaced-' + name), read(path))
    }
    for (const [name, text] of files) writePrivate(resolve(folder, name), text)
  })
}

/** Leaves the made main résumé in just these sizes. A size that goes away stays in its history. */
export async function keepSizes(wanted: readonly Paper[], paths = jobApplierPaths()) {
  const { root } = paths
  const made = regions.filter((region) => pathExists(ownTemplate(root, region)))
  if (!made.length || hasOwnTemplates(paths)) return
  const { template, fields } = editorSnapshot(made[0], root)
  for (const region of wanted)
    if (!made.includes(region))
      await replaceMain(region, { template: onPaper(template, region), fields }, root)
  for (const region of made) {
    if (wanted.includes(region)) continue
    const folder = ownFolder(root, region)
    await lockedApplication(folder, () => {
      const at = Date.now()
      // Without its template a size is out of use, so that goes first.
      for (const name of ['template.html', 'draft.json'])
        if (pathExists(resolve(folder, name)))
          movePrivate(resolve(folder, name), resolve(folder, 'history', at + '-replaced-' + name))
    })
  }
}
/** The résumés the editor opens without a job. */
export const slots = ['us', 'eu', 'eu-enterprise'] as const
export type Slot = (typeof slots)[number]
export const slotInUse = (root: string, slot: Slot) =>
  pathExists(ownTemplate(root, slot)) &&
  ['draft.json', 'start.json'].some((name) => pathExists(resolve(ownFolder(root, slot), name)))
/** Where a résumé of the editor is kept, from the app's own folder. */
const fromRoot = (root: string, folder: string) => relative(realPath(root), realPath(folder))
export const slotFolder = (root: string, slot: Slot) => fromRoot(root, ownFolder(root, slot))
/** The place of a job's own copy, which its application uses. */
export const jobFolder = (region: Paper, jobId: string) =>
  join('local/applications', jobId, 'resumes', region)

/** Gives a job its own copy. The draft goes last, because it makes the copy count. */
export function forkForJob(
  root: string,
  region: Paper,
  jobId: string,
  { template, raw }: Draft,
  enterprise: boolean,
) {
  const folder = branchFolder(root, region, jobId)
  setEnterpriseParent(root, region, jobId, enterprise)
  writePrivate(resolve(folder, 'template.html'), template)
  writePrivate(resolve(folder, 'draft.json'), raw)
}
/** The editor shows the enterprise résumé beside a copy that was forked from it. */
export function setEnterpriseParent(root: string, region: Paper, jobId: string, yes: boolean) {
  const path = parentFile(root, region, jobId)
  if (yes || pathExists(path)) writePrivate(path, JSON.stringify(yes ? 'eu-enterprise' : null))
}
/** Takes a job's copy out of use. It stays beside its old place. */
export const retireJobCopy = (root: string, region: Paper, jobId: string) => {
  const folder = branchFolder(root, region, jobId)
  movePrivate(folder, folder + '-before-' + Date.now())
}

/** Every job with a copy of its own, and when that was first edited, if its history says so. */
export function jobCopies(root: string) {
  return listFolder(resolve(jobApplierPaths(root).local, 'applications'))
    .filter((jobId) => /^\d{1,32}$/.test(jobId))
    .flatMap((jobId) =>
      regions
        .filter((region) => hasCopy(root, region, jobId))
        .map((region) => {
          const folder = branchFolder(root, region, jobId)
          const times = listFolder(resolve(folder, 'history'))
            .map((name) => parseInt(name))
            .filter((at) => at > 0)
          const from = slotFor(root, parentRegion(region, root, jobId))
          return {
            jobId,
            region,
            folder: fromRoot(root, folder),
            parent: slotInUse(root, from) ? slotFolder(root, from) : null,
            forkedMs: times.length ? Math.min(...times) : null,
          }
        }),
    )
}
/** One main résumé in one paper size stands in for the other. */
const slotFor = (root: string, region: Region): Slot =>
  region === 'eu-enterprise' || slotInUse(root, region) ? region : (soleRegion(root) ?? region)

// A fractional suffix orders inserted siblings without renumbering existing evidence.
const inserted = /^(t\d+)b\d{0,79}[1-9]$/
const slotOf = (id: string) => '<span data-field="' + id + '"></span>'
/** The bullet around a slot, cut behind it. None for a slot that is in no bullet. */
function bulletAt(template: string, id: string) {
  const at = template.indexOf(slotOf(id))
  if (at < 0) return
  const start = [...template.slice(0, at).matchAll(/<\/?li\b[^>]*>/g)].at(-1)
  const end = at + template.slice(at).search(/<\/?li\b/)
  if (!start || start[0].startsWith('</') || !template.startsWith('</li>', end)) return
  const cut = at + slotOf(id).length
  const open: { name: string; tag: string }[] = []
  for (const [tag, close, name] of template
    .slice(start.index + start[0].length, at)
    .matchAll(/<(\/?)(\w+)[^>]*>/g))
    if (close) open.splice(Math.max(0, open.map((each) => each.name).lastIndexOf(name)))
    else if (!/^(?:br|img|wbr)$/.test(name)) open.push({ name, tag })
  return {
    ...{ cut, end, li: start[0].replace(/ data-gap="[^"]*"/, ''), rest: template.slice(cut, end) },
    open: open.map(({ tag }) => tag).join(''),
    close: open
      .map(({ name }) => `</${name}>`)
      .reverse()
      .join(''),
  }
}
/** Whether a new field has nothing to do: no text, and no later field of the line to start a bullet with. */
export const idle = (template: string, id: string, text: string) =>
  inserted.test(id) &&
  (!text || (!text.trim() && !bulletAt(template, id.split('b')[0])?.rest.includes('data-field=')))
/**
 * An inserted field starts a bullet of its own behind the field it is named after, in the same
 * markup, and takes the rest of that line along. One that only starts the bullet holds a line break.
 */
export function withBullets(template: string, fields: Fields) {
  const groups = new Map<string, string[]>()
  for (const id of Object.keys(fields).sort()) {
    const anchor = inserted.exec(id)?.[1]
    if (anchor) groups.set(anchor, [...(groups.get(anchor) ?? []), id])
  }
  for (const [anchor, ids] of groups) {
    const bullet = bulletAt(template, anchor)
    if (!bullet) continue
    const { cut, end, li, open, close } = bullet
    let { rest } = bullet
    let gap = ''
    const next = rest.indexOf('<span data-field=')
    if (next >= 0 && !fields[ids.at(-1)!].trim()) {
      // What stood between the two fields would now begin the bullet. The editor needs it to join them.
      gap = rest
        .slice(0, next)
        .replace(/<[^>]*>/g, '')
        .replaceAll('"', '&quot;')
        .replaceAll('>', '&gt;')
      const tags = rest.slice(0, next).match(/<(?!br\b)[^>]*>/g) ?? []
      rest = tags.join('') + rest.slice(next)
    }
    const starts = ids.map((id, n) => {
      const kept = gap && n === ids.length - 1 ? ` data-gap="${gap}"` : ''
      return `${close}</li>${li.slice(0, -1)}${kept}>${open}${slotOf(id)}`
    })
    template = template.slice(0, cut) + starts.join('') + rest + template.slice(end)
  }
  return template
}
// The preview and the PDF keep the person's line breaks. macOS writes joined letters such as "ffi" to
// a PDF as a sign that no reader can copy, so none are joined.
const slotRule = '[data-field]{white-space:pre-wrap;font-variant-ligatures:none}'
const hasText = (html: string) => !!html.replace(/<[^>]*>/g, '').trim()

/** Refuses to print a résumé whose template has no place for some of its text. */
export function assertPlaced(template: string, fields: Fields) {
  const page = withBullets(template, fields)
  const lost = Object.entries(fields).find(
    ([id, text]) => text.trim() && !page.includes('<span data-field="' + id + '"></span>'),
  )
  if (lost)
    throw new UnprocessableContentError(
      `The résumé template has no place for “${firstWords(lost[1])}”. Move or remove this text and retry.`,
    )
}
export const firstWords = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 60 ? line.slice(0, 60).trimEnd() + '…' : line
}

export function renderDraft(template: string, fields: Fields) {
  const escape = (t: string) =>
    t
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')

  return (
    withBullets(template, fields)
      .replace('</style>', slotRule + '</style>')
      .replace(
        /(<span data-field="(t\d+(?:b\d+)?)">)<\/span>/g,
        (_, start, id) =>
          start +
          (fields[id]?.trim() || !inserted.test(id) ? escape(fields[id] ?? '') : '') +
          '</span>',
      )
      // A bullet whose text the person removed leaves no dot behind.
      .replace(/<li\b([^>]*)>((?:(?!<\/li>)[^])*)<\/li>/g, (whole, attributes, text) =>
        hasText(text) ? whole : `<li${attributes} style="display:none">${text}</li>`,
      )
      .replace(/<a href="([^"]*)">(<span data-field="(t\d+(?:b\d+)?)">)/g, (_, href, tag, id) => {
        const text = (fields[id] ?? '').trim()
        let url = ''
        if (!text) return '<a>' + tag
        if (href.startsWith('tel:')) url = 'tel:' + text.replace(/[^+\d]/g, '')
        else if (href.startsWith('mailto:')) url = 'mailto:' + text
        else url = 'https://' + text.replace(/^https?:\/\//i, '')
        return '<a href="' + escape(url) + '">' + tag
      })
  )
}

export function ensureResumeReady(root: string, jobId: string, region: string) {
  const key = region === 'EU' ? 'eu' : region === 'US' ? 'us' : undefined
  if (!key || !hasEditor(key, root)) return
  const { fields } = editorSnapshot(key, root, jobId)
  assertResolvedPrompts(fields)
}

export const hasPrompts = (fields: Fields) =>
  Object.values(fields).some((text) => /\[\[|\]\]/.test(text))
export function assertResolvedPrompts(fields: Fields) {
  if (hasPrompts(fields))
    throw Error('Fill in or remove all [[placeholders]] in the résumé before continuing.')
}

/** Puts changes in a text, or none of them when one was made from text that is no longer there. */
export function applyChanges(template: string, fields: Fields, changes: Changes) {
  const conflicts: string[] = []
  let changed = false
  for (const [key, pair] of Object.entries(changes)) {
    const anchor = inserted.exec(key)?.[1]
    if (
      !(Object.hasOwn(fields, key) || (anchor && bulletAt(template, anchor))) ||
      pair.length !== 2 ||
      pair.some((v) => v.includes('\0') || v.length > 4000)
    )
      throw Error('Invalid résumé field.')
    if (!pair.includes(fields[key] ?? '')) conflicts.push(key)
    if (pair[1] !== (fields[key] ?? '')) changed = true
  }
  if (!conflicts.length)
    for (const [key, pair] of Object.entries(changes)) {
      if (idle(template, key, pair[1])) delete fields[key]
      else fields[key] = pair[1]
    }
  return { conflicts, changed: changed && !conflicts.length }
}

export async function resume(
  region: Region,
  changes?: Changes,
  root = jobApplierPaths().root,
  jobId?: string,
  expectedVersion?: string,
  baseSource?: string,
  decision?: { field: string; run: string; reopen?: boolean },
  batch?: { field: string; run: string; reopen: boolean }[],
) {
  const paths = jobApplierPaths(root)
  if (jobId !== undefined) loadJob(jobId, paths)
  function apply() {
    const snapshot = editorSnapshot(region, root, jobId)
    const { folder, saved, raw, fields, branched } = snapshot
    let { template } = snapshot
    const decisions = resolve(folder, 'resolved.json')
    const resolved = readJson<Record<string, { run: string; hash: string }>>(decisions, {})
    if (
      decision &&
      (!jobId ||
        (decision.reopen && resolved[decision.field]?.run !== decision.run) ||
        !expectedVersion ||
        expectedVersion !== digest(raw) ||
        Object.keys(changes ?? {}).length !== 1 ||
        !Object.hasOwn(changes ?? {}, decision.field))
    )
      throw Error('Refresh the résumé before resolving this change.')
    if (
      batch?.length &&
      (!jobId ||
        !expectedVersion ||
        batch.some(
          (d) =>
            !Object.hasOwn(changes ?? {}, d.field) ||
            (d.reopen && resolved[d.field]?.run !== d.run),
        ))
    )
      throw Error('Refresh the résumé before resolving these changes.')
    if (baseSource) {
      if (!jobId) throw Error('Generate only a job copy.')
      const main = parentSnapshot(region, root, jobId)
      // Each résumé the person saves has its own slots, so a job copy moves to the new ones.
      const replaced = template !== main.template && madeByApp(main.template)
      if (
        (template !== main.template && !replaced) ||
        baseSource !== digest(main.template + main.raw)
      )
        throw Error('The main résumé template changed. Refresh first.')
      template = main.template
      for (const key of Object.keys(fields)) if (replaced || inserted.test(key)) delete fields[key]
      Object.assign(fields, main.fields)
    }
    let forked = branched
    const conflicts: string[] = []
    let version = digest(raw)
    if (expectedVersion && version !== expectedVersion)
      throw Error('The saved résumé has changed. Generate a fresh proposal.')
    if (changes) {
      const edit = applyChanges(template, fields, changes)
      conflicts.push(...edit.conflicts)
      if (!conflicts.length && (edit.changed || baseSource)) {
        const text = JSON.stringify(fields, null, 2)
        // The atomic draft write is the commit point. Until then reads use main.
        if (jobId && template !== (branched ? snapshot.template : ''))
          writePrivate(resolve(folder, 'template.html'), template)
        writePrivate(
          resolve(folder, 'history', Date.now() + '-' + version.slice(0, 12) + '.json'),
          raw,
        )
        writePrivate(saved, text)
        version = digest(text)
        forked = jobId !== undefined
        const scope = jobId ?? 'main'
        writePrivate(
          resolve(paths.applier, 'drafts', scope, region.toUpperCase() + '.html'),
          renderDraft(template, fields),
        )
      }
    }
    if ((decision || batch?.length) && !conflicts.length) {
      for (const d of decision ? [decision] : (batch ?? [])) {
        if (d.reopen) delete resolved[d.field]
        else resolved[d.field] = { run: d.run, hash: digest(fields[d.field] ?? '') }
      }
      writeJson(decisions, resolved)
    }
    return {
      resolved: Object.fromEntries(
        Object.entries(resolved)
          .filter(([id, v]) => v.run !== 'manual' || digest(fields[id] ?? '') === v.hash)
          .map(([id, v]) => [id, v.run]),
      ),
      fields,
      version,
      conflicts,
      html: renderDraft(template, fields),
      branched: forked,
    }
  }
  if (!changes) return apply()
  return lockedApplication(
    jobId ? applicationFolder(jobId, paths) : mainFolder(root, region),
    apply,
  )
}
