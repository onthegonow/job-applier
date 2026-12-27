import { resolve } from 'node:path'
import {
  applicationFolder,
  defaultRegion,
  loadJob,
  pathExists,
  readPrivate,
  jobApplierPaths,
  digest,
  writePrivate,
  readJson,
  lockedApplication,
  writeJson,
  type JobApplierPaths,
} from './storage.js'

type Region = 'eu' | 'us' | 'eu-enterprise'
type Fields = Record<string, string>
type Changes = Record<string, string[]>
type DraftName = 'posting' | Region | 'us-main' | 'eu-main'
type Pair = { left: DraftName; right: DraftName; mode: 'both' | 'left' | 'right' }
const base = (root: string) => resolve(root, 'local/cv-editor')
const read = (path: string) => readPrivate(path).toString('utf8')
function mainFolder(root: string, region: Region) {
  const dir = base(root)
  if (region === 'eu-enterprise') return resolve(dir, region)
  if (region === 'eu') return dir
  const current = resolve(dir, 'us-main')
  return pathExists(current) ? current : resolve(dir, 'us-v2')
}
function branchFolder(root: string, region: Region, jobId: string) {
  return resolve(applicationFolder(jobId, jobApplierPaths(root)), 'resumes', region)
}
export function parentRegion(region: Region, root: string, jobId: string) {
  if (
    region === 'eu' &&
    readJson<string | null>(resolve(branchFolder(root, region, jobId), 'parent.json'), null) ===
      'eu-enterprise'
  )
    return 'eu-enterprise'
  return region
}
export function enterpriseAvailable(root: string, jobId?: string) {
  return (
    (!jobId || parentRegion('eu', root, jobId) === 'eu-enterprise') &&
    pathExists(resolve(mainFolder(root, 'eu-enterprise'), 'draft.json'))
  )
}
export function parentSnapshot(region: Region, root: string, jobId: string) {
  return editorSnapshot(parentRegion(region, root, jobId), root)
}
export function branches(root: string, jobId?: string) {
  if (jobId === undefined) return []
  loadJob(jobId, jobApplierPaths(root))
  return (['us', 'eu'] as const).filter((region) =>
    pathExists(resolve(branchFolder(root, region, jobId), 'draft.json')),
  )
}

export function comparison(next?: Pair, root = jobApplierPaths().root, jobId?: string): Pair {
  const available = branches(root, jobId)
  const global = resolve(base(root), 'comparison.json')
  const path = jobId ? resolve(base(root), 'comparisons', jobId + '.json') : global
  const fallback: Pair = jobId
    ? {
        left: 'posting',
        right: defaultRegion(loadJob(jobId, jobApplierPaths(root))) === 'EU' ? 'eu' : 'us',
        mode: 'right',
      }
    : { left: 'us', right: 'eu', mode: 'both' }
  const valid = (key: DraftName) =>
    (key === 'posting' && !!jobId) ||
    (key === 'eu-enterprise' && enterpriseAvailable(root, jobId)) ||
    key === 'us' ||
    key === 'eu' ||
    available.some((r) => key === r + '-main')
  if (next) {
    if (next.left === next.right || !valid(next.left) || !valid(next.right))
      throw Error('Choose two different available résumés.')
    writeJson(path, next)
    return next
  }
  const old = readJson<Pair>(path, fallback)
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
  const template = read(resolve(source, 'template.html'))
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
/** Whether this region's main résumé came from the file the person saved. */
export const hasMadeEditor = (region: Region, root: string) =>
  hasEditor(region, root) && madeByApp(read(resolve(mainFolder(root, region), 'template.html')))
/** Whether someone set résumé files up by hand. The app never replaces those. */
export const hasOwnTemplates = ({ root, local }: JobApplierPaths) =>
  (['us', 'eu'] as const).some(
    (region) => hasEditor(region, root) && !hasMadeEditor(region, root),
  ) || ['published', 'shared.json'].some((name) => pathExists(resolve(local, 'resumes', name)))
/** Letters need the person's checked examples, or a main résumé made from their file. */
export const canWriteLetters = ({ root, local }: JobApplierPaths) =>
  pathExists(resolve(local, 'letter-profile.json')) ||
  (['us', 'eu'] as const).some((region) => hasMadeEditor(region, root))

/** Puts an approved résumé in place of the last one, which stays in its history. */
export async function replaceMain(
  region: 'us' | 'eu',
  next: { template: string; fields: Fields },
  root: string,
) {
  const folder = region === 'us' ? resolve(base(root), 'us-main') : base(root)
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
// A fractional suffix orders inserted siblings without renumbering existing evidence.
const inserted = /^(t\d+)b\d{0,79}[1-9]$/
const bulletSlot = (id: string) => '<li><span data-field="' + id + '"></span></li>'
export function withBullets(template: string, fields: Fields) {
  const groups = new Map<string, string[]>()
  for (const id of Object.keys(fields).sort()) {
    const anchor = inserted.exec(id)?.[1]
    if (anchor) groups.set(anchor, [...(groups.get(anchor) ?? []), id])
  }
  for (const [anchor, ids] of groups) {
    const slot = bulletSlot(anchor)
    template = template.replace(slot, slot + ids.map(bulletSlot).join(''))
  }
  return template
}
export function renderDraft(template: string, fields: Fields) {
  const escape = (t: string) =>
    t
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')

  return withBullets(template, fields)
    .replace(
      /(<span data-field="(t\d+(?:b\d+)?)">)<\/span>/g,
      (_, start, id) => start + escape(fields[id]) + '</span>',
    )
    .replace(/<a href="([^"]*)">(<span data-field="(t\d+)">)/g, (_, href, tag, id) => {
      const text = fields[id].trim()
      let url = ''
      if (href.startsWith('tel:')) url = 'tel:' + text.replace(/[^+\d]/g, '')
      else if (href.startsWith('mailto:')) url = 'mailto:' + text
      else if (text) url = 'https://' + text.replace(/^https?:\/\//i, '')
      return '<a' + (url ? ' href="' + escape(url) + '"' : '') + '>' + tag
    })
}

export function ensureResumeReady(root: string, jobId: string, region: string) {
  const key = region === 'EU' ? 'eu' : region === 'US' ? 'us' : undefined
  if (!key || !hasEditor(key, root)) return
  const { fields } = editorSnapshot(key, root, jobId)
  assertResolvedPrompts(fields)
}

export function assertResolvedPrompts(fields: Fields) {
  if (Object.values(fields).some((text) => /\[\[|\]\]/.test(text)))
    throw Error('Fill in or remove all [[placeholders]] in the résumé before continuing.')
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
      let changed = !!baseSource
      for (const [key, pair] of Object.entries(changes)) {
        const anchor = inserted.exec(key)?.[1]
        if (
          !(Object.hasOwn(fields, key) || (anchor && template.includes(bulletSlot(anchor)))) ||
          pair.length !== 2 ||
          pair.some((v) => v.includes('\0') || v.length > 4000)
        )
          throw Error('Invalid résumé field.')
        if (!pair.includes(fields[key] ?? '')) conflicts.push(key)
        if (pair[1] !== (fields[key] ?? '')) changed = true
      }
      if (!conflicts.length && changed) {
        for (const [key, pair] of Object.entries(changes)) {
          if (inserted.test(key) && !pair[1]) delete fields[key]
          else fields[key] = pair[1]
        }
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
