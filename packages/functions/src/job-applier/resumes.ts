import { assertPlaced, editorSnapshot, hasEditor, renderDraft } from './drafts.js'
import { desktopPdf, documentStem } from './storage.js'
import { PageFit } from './outline.schemas.js'
import { join } from 'node:path'
import { load } from 'cheerio'
import {
  pathExists,
  readPrivate,
  digest,
  fingerprint,
  jobApplierPaths,
  readJson,
  writePrivate,
  applicationFolder,
  type JobApplierPaths,
  type Region,
} from './storage.js'

export type Tailoring = {
  headline?: string
  summary?: string
  bullets?: Record<string, string[]>
}

/** The changes to a job's résumé that are kept beside it, from before the editor had job copies. */
export const tailoringOf = (jobId: string, paths: JobApplierPaths) =>
  readJson<Tailoring>(join(applicationFolder(jobId, paths), 'tailor.json'), {})

type ResumeRole = {
  company: string
  position: string
  dates: string
  bullets: string[]
}

type LegacyResume = {
  region: Region
  name?: string
  headline: string
  summary: string
  education?: string | string[]
  languages?: string | string[]
  citizenship?: string | string[]
  contact: Record<string, string>
  roles: ResumeRole[]
}

type Manifest = {
  region: Region
  html_sha256: string
  sha256: string
}

type PublishedResume = {
  region: Region
  release: Manifest
  html: string
  changes: Tailoring
  original: string
  edited?: { name: string }
}

type Resume = PublishedResume | LegacyResume

function clean(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Empty or invalid résumé field.')
  return value.trim()
}

function validate(tailoring: Tailoring): void {
  if (
    !tailoring ||
    Array.isArray(tailoring) ||
    typeof tailoring !== 'object' ||
    Object.keys(tailoring).some((key) => !['headline', 'summary', 'bullets'].includes(key))
  ) {
    throw new Error('Only headline, summary and bullets can be tailored.')
  }
  if ('headline' in tailoring) clean(tailoring.headline!)
  if ('summary' in tailoring) clean(tailoring.summary!)
  if ('bullets' in tailoring) {
    if (
      !tailoring.bullets ||
      typeof tailoring.bullets !== 'object' ||
      Array.isArray(tailoring.bullets)
    ) {
      throw new Error('Use exact company names and nonempty lists of bullets.')
    }
    for (const list of Object.values(tailoring.bullets)) {
      if (!Array.isArray(list) || !list.length)
        throw new Error('Use exact company names and nonempty lists of bullets.')
      list.forEach(clean)
    }
  }
}

export function assembleResume(
  region: Region,
  changes: Tailoring = {},
  paths = jobApplierPaths(),
  jobId?: string,
): Resume {
  if (region !== 'EU' && region !== 'US') throw new Error('Invalid region.')
  validate(changes)
  const data = join(paths.local, 'resumes')
  const published = join(data, 'published')
  if (pathExists(published)) {
    const current = join(published, region)
    const release = readJson<Manifest>(join(current, 'manifest.json'))
    const html = readPrivate(join(current, 'index.html'))
    const original = join(current, 'resume.pdf')
    if (
      release.region !== region ||
      digest(html) !== release.html_sha256 ||
      digest(readPrivate(original)) !== release.sha256
    ) {
      throw new Error('Regional résumé files differ from the verified release.')
    }
    const doc: PublishedResume = { region, release, html: html.toString('utf8'), changes, original }
    const key = region === 'EU' ? 'eu' : 'us'
    if (jobId && hasEditor(key, paths.root)) {
      const snapshot = editorSnapshot(key, paths.root, jobId)
      // A saved editor fork is a complete draft. Legacy patches only apply when no fork exists.
      if (snapshot.branched) doc.changes = {}
      const published = load(doc.html)
      const values = Object.entries(snapshot.fields)
      if (
        values.length !== published('[data-field]').length ||
        values.some(([key, value]) => published('[data-field="' + key + '"]').text() !== value)
      ) {
        assertPlaced(snapshot.template, snapshot.fields)
        doc.edited = { name: published('h1').first().text() }
        doc.html = renderDraft(snapshot.template, snapshot.fields)
      }
    }
    return doc
  }

  const key = region === 'EU' ? 'eu' : 'us'
  if (!pathExists(join(data, 'shared.json')) && hasEditor(key, paths.root)) {
    // The editor holds the only copy, so there is no release it could differ from.
    const { template, fields, branched } = editorSnapshot(key, paths.root, jobId)
    assertPlaced(template, fields)
    const html = renderDraft(template, fields)
    return {
      region,
      release: { region, html_sha256: '', sha256: '' },
      html,
      changes: branched ? {} : changes,
      original: '',
      edited: { name: load(html)('h1').first().text() },
    }
  }

  const shared = readJson<LegacyResume>(join(data, 'shared.json'))
  const variant = readJson<LegacyResume>(join(data, region + '.json'))
  if (variant.region !== region) throw new Error('Mismatched regional profile.')
  const doc = { ...shared, ...variant, contact: { ...shared.contact, ...variant.contact } }
  if (changes.headline) doc.headline = clean(changes.headline)
  if (changes.summary) doc.summary = clean(changes.summary)
  for (const [company, list] of Object.entries(changes.bullets ?? {})) {
    const role = doc.roles.find((item) => item.company === company)
    if (!role) throw new Error('Use exact company names and nonempty lists of bullets.')
    role.bullets = list.map(clean)
  }
  return doc
}

function legacyHtml(doc: LegacyResume): string {
  const $ = load(`<!doctype html><meta charset="utf-8"><style>
    @page {size: ${doc.region === 'EU' ? 'A4' : 'Letter'}; margin: 0}
    *{box-sizing:border-box} body{margin:0;color:#242320;font:13px/1.4 Arial,sans-serif}
    .page{padding:42px;width:100%} header{display:grid;grid-template-columns:1fr auto;gap:12px;border-bottom:1px solid;padding-bottom:14px}
    h1{font-size:27px;margin:0} .headline{font-size:15px} h2{margin:0;font-size:14px} p,ul{margin:6px 0 12px}
    .details{white-space:pre-line;text-align:right} small{color:#444}
    </style><main class="page"><header><div><h1></h1><div class="headline"></div></div><div class="details"></div></header>
    <p></p><section></section><footer></footer></main>`)
  $('h1').text(doc.name || '')
  $('.headline').text(doc.headline)
  const details = $('.details')
  for (const [kind, value] of Object.entries(doc.contact)) {
    if (typeof value !== 'string' || !value) continue
    if (kind === 'email')
      details.append(
        $('<a>')
          .attr('href', 'mailto:' + value)
          .text(value),
      )
    else details.append($('<div>').text(value))
  }
  $('.page > p').text(doc.summary)
  for (const role of doc.roles) {
    const article = $('<article>')
    article.append(
      $('<h2>').text(role.position + ' · ' + role.company),
      $('<small>').text(role.dates),
    )
    const list = $('<ul>')
    role.bullets.forEach((bullet) => list.append($('<li>').text(bullet)))
    article.append(list)
    $('section').append(article)
  }
  for (const field of [doc.education, doc.languages, doc.citizenship]) {
    if (field) $('footer').append($('<div>').text(Array.isArray(field) ? field.join(' · ') : field))
  }
  return $.html()
}

function tailoredHtml(doc: PublishedResume): string {
  const $ = load(doc.html)
  $('.download-bar').remove()
  if (doc.edited) {
    $('title').text(doc.edited.name + ' — ' + doc.region + ' résumé')
    // The template's own styles find a line by its slot. Without it, separate lines run together.
    $('[data-field]').css('white-space', 'pre-wrap')
  }
  if (doc.changes.headline) {
    if ($('.headline').length !== 1) throw new Error('Résumé headline missing.')
    $('.headline').text(clean(doc.changes.headline))
  }
  if (doc.changes.summary) {
    if ($('.page > p').length !== 1) throw new Error('Résumé summary missing.')
    $('.page > p').text(clean(doc.changes.summary))
  }
  for (const [company, list] of Object.entries(doc.changes.bullets ?? {})) {
    const articles = $('article').filter((_, article) => {
      const title = $(article).find('strong').first().text().trim()
      const employer = $(article).find('strong + span').first().text().replace(/^—\s*/, '').trim()
      return company === title || company === employer
    })
    if (articles.length !== 1 || articles.find('ul').length !== 1)
      throw new Error('Invalid employer or bullets.')
    const ul = articles.find('ul').empty()
    list.forEach((value) => ul.append($('<li>').text(clean(value))))
  }
  // Archived HTML is never permitted to execute or load network resources.
  $('script, iframe, object, embed, link[rel="stylesheet"]').remove()
  return $.html()
}

export const resumeSource = fingerprint

export function resumeFileStem(doc: Resume) {
  const name =
    'release' in doc ? (doc.edited?.name ?? load(doc.html)('h1').first().text()) : doc.name
  return documentStem(name) + '-' + doc.region
}

/** Prints a résumé and writes nothing, so that a preview is the very PDF that an export makes. */
export async function printedResume(doc: Resume): Promise<{ html: string; pdf: Buffer }> {
  if ('release' in doc && !doc.edited && !Object.keys(doc.changes).length) {
    const { html } = doc
    const pdf = readPrivate(doc.original)
    if (digest(pdf) !== doc.release.sha256 || digest(html) !== doc.release.html_sha256) {
      throw new Error('Release changed during preparation.')
    }
    return { html, pdf }
  }
  const html = 'release' in doc ? tailoredHtml(doc) : legacyHtml(doc)
  const pdf = await (desktopPdf({ html }) ??
    import('./pdf.js').then(({ printResume }) => printResume(html)))
  return { html, pdf }
}

/** A résumé's text from the editor, as it goes to the printer. */
export const editedPage = (region: 'EU' | 'US', html: string) =>
  ({
    region,
    release: { region, html_sha256: '', sha256: '' },
    html,
    changes: {},
    original: '',
    edited: { name: load(html)('h1').first().text() },
  }) satisfies PublishedResume

/** How far this text is from its page limit, by the layout that `printedResume` prints or refuses. */
export async function measuredResume(region: Region, html: string, pages: number) {
  const request = { html: tailoredHtml(editedPage(region, html)), measure: pages }
  const fit = await (desktopPdf(request) ??
    import('./pdf.js').then(({ measureResume }) => measureResume(request.html, pages)))
  return PageFit.parse(JSON.parse(fit.toString('utf8')))
}

export async function buildResume(doc: Resume, dest: string): Promise<string> {
  const prefix = join(dest, resumeFileStem(doc))
  const { html, pdf } = await printedResume(doc)
  writePrivate(prefix + '.html', html)
  writePrivate(prefix + '.pdf', pdf)
  return prefix + '.pdf'
}
