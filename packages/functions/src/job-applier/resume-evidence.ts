import { load } from 'cheerio'
import type { Insertable, Transaction } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import { readReview, matches } from './assessment.js'
import type { Criterion } from './assessment.schemas.js'
import { comparison, editorSnapshot, renderDraft } from './drafts.js'
import { getReviewedRequirements, requirementId } from './requirements.js'
import type { GoogleSheetsGateway } from './google-sheets.js'
import { applicationFolder, digest, lockedApplication, type JobApplierPaths } from './storage.js'

type Item = z.infer<typeof Criterion>
type Row = Insertable<DB['jobApplierResumeEvidence']>
const clean = (s: string) => s.replace(/\s+/gu, ' ').trim()

// Never resurrect deleted highlights from old scoring results. Keep changed
// passages in the snapshot but exclude them from future callouts.
export async function resumeEvidence(
  store: GoogleSheetsGateway,
  paths: JobApplierPaths,
  jobId: string,
  version: number,
  displayed?: Item[],
) {
  const catalog = await getReviewedRequirements(store, jobId, paths)
  const indexed = new Map(catalog.requirements.map((r) => [r.id, r]))
  const items: Item[] =
    catalog.status === 'ready'
      ? Array.from(indexed.values(), (r) => ({
          text: r.text,
          quote: r.quote,
          group: r.importance === 'preferred' ? 'preferred' : 'core',
        }))
      : (displayed ?? [])
  const capturedAt = new Date().toISOString()
  return lockedApplication(applicationFolder(jobId, paths), () => {
    const pair = comparison(undefined, paths.root, jobId)
    const shown = pair.mode === 'both' ? [pair.left, pair.right] : [pair[pair.mode]]
    const documents = shown.filter((d) => d !== 'posting')
    if (!documents.length) {
      const other = pair.left === 'posting' ? pair.right : pair.left
      if (other !== 'posting') documents.push(other)
    }
    const rows: Row[] = []
    for (const document of documents) {
      const region =
        document === 'eu-enterprise' ? document : document.startsWith('us') ? 'us' : 'eu'
      const { review, citations } = readReview({ jobId, document }, paths)
      const criteria = items.length
        ? items
        : (review?.criteria ?? citations.map((c) => c.criterion))
      if (!criteria.length) continue
      const snapshot = editorSnapshot(
        region,
        paths.root,
        document === region && document !== 'eu-enterprise' ? jobId : undefined,
      )
      const $ = load(renderDraft(snapshot.template, snapshot.fields))
      const page = $('.page')
      page.find('li,div,article,p,br,section,h1,header').append(' ')
      const text = clean(page.text())
      const resumeVersion = digest(snapshot.raw)
      const distinct = new Map(criteria.map((c) => [JSON.stringify([c.text, c.quote, c.group]), c]))
      for (const c of distinct.values()) {
        const id =
          catalog.requirements.find((r) => r.text === c.text && r.quote === c.quote)?.id ??
          requirementId(c.text)
        const passages = citations
          .filter((v) => matches(v.criterion, c))
          .map(({ quote, start }) => {
            const needle = clean(quote)
            const offset = text.indexOf(needle)
            return { quote, start, current: offset >= 0 && offset === text.lastIndexOf(needle) }
          })
        rows.push({
          jobId,
          document,
          requirementId: id,
          requirement: c.text,
          postingQuote: c.quote,
          importance: c.group,
          applicationVersion: version,
          resumeVersion,
          capturedAt,
          passagesJson: JSON.stringify(passages),
        })
      }
    }
    return rows
  })
}

// Runs inside the checkbox transaction. Rechecking replaces the previous
// snapshot for these documents, including requirements whose last highlight was cleared.
export async function saveResumeEvidence(tx: Transaction<DB>, rows: Row[]) {
  if (!rows.length) return
  await tx
    .deleteFrom('jobApplierResumeEvidence')
    .where('jobId', '=', rows[0].jobId)
    .where('document', 'in', [...new Set(rows.map((r) => r.document))])
    .execute()
  for (let i = 0; i < rows.length; i += 75)
    await tx
      .insertInto('jobApplierResumeEvidence')
      .values(rows.slice(i, i + 75))
      .execute()
}
