import { resolve } from 'node:path'
import {
  documentStem,
  pathExists,
  readPrivate,
  jobApplierPaths,
  digest,
  writePrivate,
  readJson,
  lockedApplication,
} from './storage.js'

type Region = 'eu' | 'us'
type Fields = Record<string, string>
type Changes = Record<string, string[]>
type DraftName = Region | 'original'
type Pair = { left: DraftName; right: DraftName; mode: 'both' | 'left' | 'right' }
const base = (root: string) => resolve(root, 'local/cv-editor')
const read = (path: string) => readPrivate(path).toString('utf8')
export function comparison(next?: Pair, root = jobApplierPaths().root): Pair {
  const path = resolve(base(root), 'comparison.json')
  if (next) {
    if (next.left === next.right) throw Error('Choose two different versions.')
    writePrivate(path, JSON.stringify(next))
    return next
  }
  return readJson<Pair>(path, { left: 'original', right: 'us', mode: 'both' })
}
export function originalResume(root = jobApplierPaths().root) {
  return readPrivate(resolve(base(root), 'original.png')).toString('base64')
}
export async function resume(region: Region, changes?: Changes, root = jobApplierPaths().root) {
  const folder = resolve(base(root), region === 'us' ? 'us-v2' : '.')
  const saved = resolve(folder, 'draft.json')
  const template = read(resolve(folder, 'template.html'))
  const escape = (t: string) =>
    t
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  function render(fields: Fields) {
    return template
      .replace(
        /(<span data-field="(t\d+)">)<\/span>/g,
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
  function apply() {
    const raw = read(pathExists(saved) ? saved : resolve(folder, 'start.json'))
    const fields: Fields = JSON.parse(raw)
    const conflicts: string[] = []
    let version = digest(raw)
    if (changes) {
      for (const [key, pair] of Object.entries(changes)) {
        if (
          !Object.hasOwn(fields, key) ||
          pair.length !== 2 ||
          pair.some((v) => v.includes('\0') || v.length > 4000)
        )
          throw Error('Invalid résumé field.')
        if (!pair.includes(fields[key])) conflicts.push(key)
      }
      if (!conflicts.length) {
        for (const [key, pair] of Object.entries(changes)) fields[key] = pair[1]
        const text = JSON.stringify(fields, null, 2)
        if (text !== raw) {
          writePrivate(
            resolve(folder, 'history', Date.now() + '-' + version.slice(0, 12) + '.json'),
            raw,
          )
          writePrivate(saved, text)
          version = digest(text)
        }
        const target = resolve(
          root,
          'outputs/job-applier/drafts',
          region === 'us' ? 'US-v2' : 'Version-B',
        )
        writePrivate(
          resolve(target, documentStem(fields.t1) + (region === 'us' ? '-US-v2.html' : '-EU.html')),
          render(fields),
        )
      }
    }
    return { fields, version, conflicts, html: render(fields) }
  }
  return changes ? lockedApplication(folder, apply) : apply()
}
