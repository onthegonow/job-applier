import type { z } from 'zod'
import { editorSnapshot, firstWords, renderDraft } from './drafts.js'
import type { DocumentContext, DraftFit, PageFit, Proposal } from './outline.schemas.js'
import { measuredResume } from './resumes.js'
import { jobApplierPaths } from './storage.js'

type Context = z.infer<typeof DocumentContext>
type Fit = z.infer<typeof PageFit>
type Changes = { field: string; text: string }[]

/** Measures the job's résumé with these changes in it, for the lines that an edit may change. */
export async function pageWith(data: Context, changes: Changes = []): Promise<Fit> {
  const region = data.region === 'EU' ? 'eu' : 'us'
  const { template, fields } = editorSnapshot(region, jobApplierPaths().root, data.id)
  for (const { field, text } of changes) fields[field] = text
  const html = renderDraft(template, fields)
  const fit = await measuredResume(data.region, html, data.maxPages ?? 1)
  const editable = new Set(data.editable.map(({ field }) => field))
  return { ...fit, fields: fit.fields.filter(({ field }) => editable.has(field)) }
}

/** The fields that take more printed lines than before (1), or fewer (-1). */
const moved = (now: Fit, then: Fit | undefined, way: 1 | -1) =>
  now.fields
    .filter(({ field, lines }) => {
      const before = then?.fields.find((each) => each.field === field)
      return before && (lines - before.lines) * way > 0
    })
    .map(({ field }) => field)

/** With all the changes, and without those that save a line: each one is accepted by itself. */
export async function draftPage(
  data: Context,
  changes: Changes,
): Promise<z.infer<typeof DraftFit>> {
  const all = await pageWith(data, changes)
  const trims = moved(all, data.page, -1)
  const rest = changes.filter(({ field }) => !trims.includes(field))
  const { linesLeft } = trims.length ? await pageWith(data, rest) : all
  return { ...all, linesLeftWithoutTrims: linesLeft }
}

const lines = (count: number) => `${count} ${count === 1 ? 'line' : 'lines'}`
/**
 * Says what the measurement means for the person: that the résumé is still too long with every
 * suggestion accepted, or which suggestions need the shorter lines. It never refuses a proposal.
 */
export function withPageNotes(
  data: Context,
  result: z.infer<typeof Proposal>,
  fit: z.infer<typeof DraftFit>,
): z.infer<typeof Proposal> {
  const limit = (data.maxPages ?? 1) > 1 ? `${data.maxPages} pages` : 'one page'
  const over = [
    fit.linesLeft < 0 &&
      `With every suggestion accepted, it still runs ${lines(-fit.linesLeft)} over ${limit}.`,
    fit.cutOff && `With every suggestion accepted, “${firstWords(fit.cutOff)}” is cut off.`,
  ].filter(Boolean)
  const { overview } = result
  const longer = moved(fit, data.page, 1)
  const trims = moved(fit, data.page, -1)
  const shorter = result.changes.filter(({ field }) => trims.includes(field))
  const names = shorter.map(({ original }) => `“${firstWords(original ?? '').slice(0, 40)}”`)
  const needs =
    fit.linesLeft >= 0 && fit.linesLeftWithoutTrims < 0 && names.length
      ? ` It adds to the length: the résumé stays within ${limit} only if you also accept the shorter ${names.slice(0, 3).join(', ')}.`
      : ''
  return {
    ...result,
    ...(over.length &&
      typeof overview === 'object' && {
        overview: { ...overview, fix: [overview.fix, ...over].join(' ') },
      }),
    changes: result.changes.map((change) => ({
      ...change,
      ...(needs && longer.includes(change.field) && { reason: (change.reason ?? '') + needs }),
      ...(fit.linesLeftWithoutTrims < 0 && trims.includes(change.field) && { forPage: true }),
    })),
  }
}
