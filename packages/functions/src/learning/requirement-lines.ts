// The table that the person sees as “Requirement responses”: every requirement with the approved
// lines that show it. The lines and their matches are kept in `approved-lines.ts`.
import type { z } from 'zod'
import type { SingletonServices } from '../application-types.js'
import { editorSnapshot, hasEditor } from '../job-applier/drafts.js'
import { jobApplierPaths } from '../job-applier/storage.js'
import { trackedJob } from '../job-applier/tracked-jobs.js'
import { approvedMatches, linesOf, requirementsOf, samePlace, takenBack } from './approved-lines.js'
import type { RequirementLines, RequirementLinesInput } from './learning.schemas.js'
import { aboutEmployer, topics } from './letter-lines.js'

type Row = z.infer<typeof RequirementLines>['rows'][number]

/**
 * Compares two requirements by the words they share, where a rare word counts for more. It is only
 * for looking: the table says “similar” and shows the other requirement, and an assistant that
 * writes judges by meaning.
 */
function comparison(all: string[]) {
  const known = new Map(all.map((text) => [text, topics(text)]))
  const count = new Map<string, number>()
  for (const words of known.values())
    for (const word of words) count.set(word, (count.get(word) ?? 0) + 1)
  const weight = (words: string[]) =>
    words.reduce((sum, word) => sum + Math.log(1 + known.size / count.get(word)!), 0)
  return (a: string, b: string) => {
    const [one, other] = [[...known.get(a)!], [...known.get(b)!]]
    const shared = one.filter((word) => known.get(b)!.has(word))
    if (shared.length < 2) return false
    return weight(shared) / Math.sqrt(weight(one) * weight(other)) >= 0.2
  }
}

/** This job's requirements in their order, then the others, each with its approved lines. */
export async function requirementLines(
  { kysely, catalogSheets }: Pick<SingletonServices, 'kysely' | 'catalogSheets'>,
  { jobId, document }: z.infer<typeof RequirementLinesInput>,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof RequirementLines>> {
  const [job, requirements, { rows, removed }, gone] = await Promise.all([
    trackedJob(kysely, jobId),
    requirementsOf(catalogSheets, jobId, paths),
    approvedMatches(kysely, document),
    takenBack(kysely, jobId, document),
  ])
  const sides = (['us', 'eu'] as const)
    .filter((side) => hasEditor(side, paths.root))
    .map((side) => {
      const { template, fields } = editorSnapshot(side, paths.root, jobId)
      return { side, lines: linesOf(template, fields), text: Object.values(fields).join('\n') }
    })
  const own = sides.map(({ text }) => text).join('\n')

  // One line for each wording under one employer and role, with every job it stands in.
  type Line = Pick<Row, 'text' | 'place' | 'jobs' | 'fields' | 'names'> & {
    shows: Map<string, Pick<Row, 'requirement' | 'status'>>
  }
  const lines = new Map<string, Line>()
  for (const { section, place, text, approvedMs, ...row } of rows) {
    if (row.jobId !== jobId && (gone.get(text) ?? -1) > approvedMs) continue
    const key = JSON.stringify([section, place, text])
    const line: Line = lines.get(key) ?? {
      ...{ text, place, jobs: [], shows: new Map() },
      names:
        document === 'letter' && row.company !== job?.company && aboutEmployer(text, row, own)
          ? row.company
          : null,
      fields: Object.fromEntries(
        sides.map(({ side, lines: here }) => [
          side,
          here
            .filter(
              (each) =>
                each.section === section && (section !== 'bullet' || samePlace(each.place, place)),
            )
            .map(({ field }) => field),
        ]),
      ),
    }
    const from = { id: row.jobId, name: `${row.title}, ${row.company}` }
    if (!line.jobs.some(({ id }) => id === from.id)) line.jobs.push(from)
    // What one check says it shows in full counts for more than what another says of it.
    if (line.shows.get(row.requirementId)?.status !== 'covered')
      line.shows.set(row.requirementId, { requirement: row.requirement, status: row.status })
    lines.set(key, line)
  }

  const alike = comparison([
    ...new Set([...requirements.map(({ text }) => text), ...rows.map((row) => row.requirement)]),
  ])
  const found: Row[] = []
  const none = { text: '', place: '', jobs: [], fields: {}, names: null, similar: null }
  requirements.forEach(({ id: requirementId, text: requirement }, i) => {
    const about = { requirementId, requirement, number: i + 1 }
    const shown = [...lines.values()].flatMap(({ shows, ...line }): Row[] => {
      // It is about the employer it was written to, so this job can't use it.
      if (line.names || removed([line.text], { id: requirementId, text: requirement })) return []
      const same = shows.get(requirementId)
      if (same) return [{ ...about, ...line, status: same.status, similar: null }]
      const near = [...shows.values()].find((each) => alike(requirement, each.requirement))
      return near ? [{ ...about, ...line, status: 'similar', similar: near.requirement }] : []
    })
    const order = { covered: 0, partial: 1, similar: 2, none: 3 }
    shown.sort((a, b) => order[a.status] - order[b.status])
    found.push(...(shown.length ? shown : [{ ...about, ...none, status: 'none' as const }]))
  })
  const here = new Set(requirements.map(({ id }) => id))
  for (const { shows, ...line } of lines.values())
    for (const [requirementId, { requirement, status }] of shows)
      if (!here.has(requirementId) || line.names)
        found.push({ requirementId, requirement, number: null, ...line, status, similar: null })
  return { rows: found }
}
